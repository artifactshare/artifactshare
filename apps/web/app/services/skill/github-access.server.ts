import { type Kysely, sql } from 'kysely'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import {
  forgetInstallationToken,
  GitHubApiError,
  installationAccessToken,
  type GitHubAppConfig,
} from '~/services/github-app/github-app.server'
import { gitHubAppForWorkspace } from '~/services/github-app/github-app-env.server'
import type { DB } from '~/types/db'
import {
  anonymousGitHub,
  fetchGitRefs,
  type GitHubReader,
  type GitHubRefusal,
  type GitRefs,
} from './github-folder.server'

const CANDIDATES = 5
const REFUSED_TOKEN: ReadonlySet<number> = new Set([401, 403, 404])

type Opened = { kind: 'ok'; reader: GitHubReader; refs: GitRefs }

export async function openGitHubRepository(
  db: Kysely<DB>,
  workspaceId: string,
  repository: string,
  installationId: number | null,
  fetcher: typeof fetch = fetch,
): Promise<Opened | GitHubRefusal> {
  if (installationId !== null) {
    const pinned = await sourceReader(db, workspaceId, installationId, fetcher)
    const opened =
      pinned.kind === 'ok' ? await withRefs(repository, pinned.reader) : pinned
    if (opened.kind !== 'github-app-unavailable') return opened
  }
  const anonymous = await withRefs(repository, anonymousGitHub(fetcher))
  if (anonymous.kind !== 'repository-unavailable') return anonymous
  const config = await gitHubAppForWorkspace(workspaceId)
  if (!config) return anonymous
  let refusal: GitHubRefusal = { kind: 'github-app-unavailable' }
  for (const candidate of await ownerInstallations(
    db,
    workspaceId,
    repository,
  )) {
    if (candidate === installationId) continue
    const reader = await tokenReader(config, candidate, fetcher)
    const opened =
      reader.kind === 'ok' ? await withRefs(repository, reader.reader) : reader
    if (opened.kind === 'ok') return opened
    if (opened.kind === 'github-unreachable') refusal = opened
  }
  return refusal
}

export async function sourceReader(
  db: Kysely<DB>,
  workspaceId: string,
  installationId: number | null,
  fetcher: typeof fetch = fetch,
): Promise<{ kind: 'ok'; reader: GitHubReader } | GitHubRefusal> {
  if (installationId === null)
    return { kind: 'ok', reader: anonymousGitHub(fetcher) }
  const [config, linked] = await Promise.all([
    gitHubAppForWorkspace(workspaceId),
    db
      .selectFrom('github_installations')
      .select('installation_id')
      .where('installation_id', '=', installationId)
      .where('workspace_id', '=', workspaceId)
      .where('suspended_at', 'is', null)
      .executeTakeFirst(),
  ])
  if (!config || !linked) return { kind: 'github-app-unavailable' }
  return tokenReader(config, installationId, fetcher)
}

async function withRefs(
  repository: string,
  reader: GitHubReader,
): Promise<Opened | GitHubRefusal> {
  const refs = await fetchGitRefs(repository, reader)
  if (refs.kind === 'github-app-unavailable' && reader.installation)
    forgetInstallationToken(reader.installation.id)
  return refs.kind === 'ok' ? { kind: 'ok', reader, refs: refs.refs } : refs
}

async function ownerInstallations(
  db: Kysely<DB>,
  workspaceId: string,
  repository: string,
): Promise<number[]> {
  const owner = repository.split('/')[0]!.toLowerCase()
  const rows = await db
    .selectFrom('github_installations')
    .select('installation_id')
    .where('workspace_id', '=', workspaceId)
    .where('suspended_at', 'is', null)
    .where(sql<string>`lower(account_login)`, '=', owner)
    .orderBy('linked_at')
    .limit(CANDIDATES)
    .execute()
  return rows.map((row) => row.installation_id)
}

async function tokenReader(
  config: GitHubAppConfig,
  installationId: number,
  fetcher: typeof fetch,
): Promise<{ kind: 'ok'; reader: GitHubReader } | GitHubRefusal> {
  try {
    const { token } = await installationAccessToken(installationId, {
      config,
      fetcher,
    })
    return {
      kind: 'ok',
      reader: { fetcher, installation: { id: installationId, token } },
    }
  } catch (error) {
    logErrorDiagnostic('github_app.installation_token', error, {
      installationId,
    })
    return error instanceof GitHubApiError && REFUSED_TOKEN.has(error.status)
      ? { kind: 'github-app-unavailable' }
      : { kind: 'github-unreachable' }
  }
}
