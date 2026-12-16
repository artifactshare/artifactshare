import { type Kysely, sql } from 'kysely'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { decodeBase64Url, encodeBase64Url } from '~/lib/base64url'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { constantTimeEqual, hmacSha256Base64Url } from '~/lib/hmac'
import type { TeamMutationResult } from '~/lib/team-management'
import { requireWorkspaceAdmin } from '~/modules/access'
import type { DB, GitHubAccountType } from '~/types/db'
import {
  exchangeUserCode,
  findUserInstallation,
  installationAccessToken,
  listInstallationRepositories,
  verifyWebhookSignature,
  type GitHubAppConfig,
} from './github-app.server'

type Actor = { id: string; workspaceId: string }

const STATE_TTL_MS = 10 * 60 * 1000
const STATE_PURPOSE = 'github-app-link'
const ENCODER = new TextEncoder()
const DECODER = new TextDecoder('utf-8', { fatal: true })

const stateSchema = z.object({
  user_id: z.string().min(1),
  workspace_id: z.string().min(1),
  exp: z.number(),
  nonce: z.string().min(1),
})

function stateKey(config: Pick<GitHubAppConfig, 'clientSecret'>) {
  return `${STATE_PURPOSE}:${config.clientSecret}`
}

export async function signGitHubLinkState(
  config: Pick<GitHubAppConfig, 'clientSecret'>,
  actor: Actor,
  nowMs = Date.now(),
): Promise<string> {
  const body = encodeBase64Url(
    ENCODER.encode(
      JSON.stringify({
        user_id: actor.id,
        workspace_id: actor.workspaceId,
        exp: nowMs + STATE_TTL_MS,
        nonce: nanoid(12),
      }),
    ),
  )
  return `${body}.${await hmacSha256Base64Url(stateKey(config), body)}`
}

async function stateMatchesActor(
  config: Pick<GitHubAppConfig, 'clientSecret'>,
  state: string,
  actor: Actor,
  nowMs: number,
): Promise<boolean> {
  const [body, signature, ...rest] = state.split('.')
  if (!body || !signature || rest.length > 0) return false
  const expected = await hmacSha256Base64Url(stateKey(config), body)
  if (!constantTimeEqual(signature, expected)) return false
  let raw: unknown
  try {
    raw = JSON.parse(DECODER.decode(decodeBase64Url(body)))
  } catch {
    return false
  }
  const parsed = stateSchema.safeParse(raw)
  return (
    parsed.success &&
    parsed.data.exp > nowMs &&
    parsed.data.user_id === actor.id &&
    parsed.data.workspace_id === actor.workspaceId
  )
}

export type GitHubLinkResult =
  | { kind: 'linked'; accountLogin: string }
  | { kind: 'invalid-state' }
  | { kind: 'forbidden' }
  | { kind: 'not-authorized' }
  | { kind: 'in-use' }
  | { kind: 'github-failed' }

function accountType(type: string): GitHubAccountType | null {
  return type === 'Organization' || type === 'User' ? type : null
}

export async function completeGitHubLink({
  db,
  config,
  actor,
  installationId,
  state,
  code,
  fetcher = fetch,
  now = Date.now,
}: {
  db: Kysely<DB>
  config: GitHubAppConfig
  actor: Actor
  installationId: number
  state: string
  code: string
  fetcher?: typeof fetch
  now?: () => number
}): Promise<GitHubLinkResult> {
  if (!(await stateMatchesActor(config, state, actor, now())))
    return { kind: 'invalid-state' }
  if ((await requireWorkspaceAdmin(db, actor)).kind !== 'ok')
    return { kind: 'forbidden' }

  let installation
  try {
    const userToken = await exchangeUserCode(config, code, fetcher)
    installation = await findUserInstallation(
      userToken,
      installationId,
      fetcher,
    )
  } catch (error) {
    logErrorDiagnostic('github_app.link', error, { installationId })
    return { kind: 'github-failed' }
  }
  const type = installation?.account && accountType(installation.account.type)
  if (!installation?.account || !type) return { kind: 'not-authorized' }

  const linkedAt = new Date(now()).toISOString()
  await db
    .insertInto('github_installations')
    .values({
      installation_id: installationId,
      account_login: installation.account.login,
      account_type: type,
      workspace_id: actor.workspaceId,
      linked_by_id: actor.id,
      linked_at: linkedAt,
      suspended_at: installation.suspended_at ?? null,
    })
    .onConflict((oc) =>
      oc
        .column('installation_id')
        .doUpdateSet((eb) => ({
          account_login: eb.ref('excluded.account_login'),
          account_type: eb.ref('excluded.account_type'),
          suspended_at: eb.ref('excluded.suspended_at'),
        }))
        .where('github_installations.workspace_id', '=', actor.workspaceId),
    )
    .execute()
  const owner = await db
    .selectFrom('github_installations')
    .select('workspace_id')
    .where('installation_id', '=', installationId)
    .executeTakeFirst()
  if (owner?.workspace_id !== actor.workspaceId) return { kind: 'in-use' }
  await markWaitingSourcesDue(db, installationId, now())
  return { kind: 'linked', accountLogin: installation.account.login }
}

const WAITING_FOR_ACCESS = [
  'github-app-unavailable',
  'repository-unavailable',
] as const

async function markWaitingSourcesDue(
  db: Kysely<DB>,
  installationId: number,
  nowMs: number,
): Promise<void> {
  const installation = await db
    .selectFrom('github_installations')
    .select('account_login')
    .where('installation_id', '=', installationId)
    .where('suspended_at', 'is', null)
    .executeTakeFirst()
  if (!installation) return
  const now = new Date(nowMs).toISOString()
  await db
    .updateTable('skill_sources')
    .set({ next_check_at: now })
    .where('problem', 'in', WAITING_FOR_ACCESS)
    .where('next_check_at', '>', now)
    .where(
      sql<string>`lower(substr(repository, 1, instr(repository, '/') - 1))`,
      '=',
      installation.account_login.toLowerCase(),
    )
    .execute()
}

export type GitHubInstallationListItem = {
  installationId: number
  accountLogin: string
  accountType: GitHubAccountType
  linkedAt: string
  linkedByName: string | null
  suspended: boolean
}

async function listWorkspaceGitHubInstallations(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<GitHubInstallationListItem[]> {
  const rows = await db
    .selectFrom('github_installations')
    .leftJoin('users', 'users.id', 'github_installations.linked_by_id')
    .select([
      'github_installations.installation_id as installationId',
      'github_installations.account_login as accountLogin',
      'github_installations.account_type as accountType',
      'github_installations.linked_at as linkedAt',
      'github_installations.suspended_at as suspendedAt',
      'users.name as userName',
      'users.email as userEmail',
    ])
    .where('github_installations.workspace_id', '=', workspaceId)
    .orderBy('github_installations.linked_at', 'desc')
    .execute()
  return rows.map((row) => ({
    installationId: row.installationId,
    accountLogin: row.accountLogin,
    accountType: row.accountType,
    linkedAt: row.linkedAt,
    linkedByName: row.userEmail ? row.userName?.trim() || row.userEmail : null,
    suspended: row.suspendedAt !== null,
  }))
}

export async function listGitHubInstallationsForAdmin(
  db: Kysely<DB>,
  actor: Actor,
): Promise<GitHubInstallationListItem[] | null> {
  if ((await requireWorkspaceAdmin(db, actor)).kind !== 'ok') return null
  return listWorkspaceGitHubInstallations(db, actor.workspaceId)
}

export async function unlinkGitHubInstallation(
  db: Kysely<DB>,
  actor: Actor,
  installationId: number,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceAdmin(db, actor)
  if (authorized.kind !== 'ok') return authorized
  const result = await db
    .deleteFrom('github_installations')
    .where('installation_id', '=', installationId)
    .where('workspace_id', '=', actor.workspaceId)
    .executeTakeFirst()
  return Number(result.numDeletedRows) === 0
    ? { kind: 'not-found' }
    : { kind: 'ok' }
}

const installationEventSchema = z.object({
  action: z.string(),
  installation: z.object({
    id: z.number().int().positive(),
    suspended_at: z.string().nullable().optional(),
  }),
})

const pushEventSchema = z.object({
  ref: z.string(),
  deleted: z.boolean().optional(),
  installation: z.object({ id: z.number().int().positive() }),
  repository: z.object({
    full_name: z.string().min(3).max(200),
    default_branch: z.string().min(1),
  }),
})

const BRANCH_REF = 'refs/heads/'

type GitHubWebhookOutcome =
  | 'unlinked'
  | 'suspended'
  | 'unsuspended'
  | 'checks-due'
  | 'ignored'

export async function receiveGitHubWebhook(
  db: Kysely<DB>,
  webhookSecret: string,
  request: Request,
): Promise<Response> {
  const body = await request.text()
  const signed = await verifyWebhookSignature(
    webhookSecret,
    body,
    request.headers.get('x-hub-signature-256'),
  )
  if (!signed) return new Response('Invalid signature', { status: 401 })
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch {
    return new Response('Invalid JSON', { status: 400 })
  }
  const outcome = await applyGitHubWebhook(
    db,
    request.headers.get('x-github-event'),
    payload,
  )
  return Response.json({ outcome })
}

async function applyGitHubWebhook(
  db: Kysely<DB>,
  event: string | null,
  payload: unknown,
  nowMs = Date.now(),
): Promise<GitHubWebhookOutcome> {
  if (event === 'push') return markPushedSourcesDue(db, payload, nowMs)
  const parsed = installationEventSchema.safeParse(payload)
  if (!parsed.success) return 'ignored'
  const { action, installation } = parsed.data
  if (event === 'installation_repositories') {
    if (action !== 'added') return 'ignored'
    await markWaitingSourcesDue(db, installation.id, nowMs)
    return 'checks-due'
  }
  if (event !== 'installation') return 'ignored'
  if (action === 'deleted') {
    await db
      .deleteFrom('github_installations')
      .where('installation_id', '=', installation.id)
      .execute()
    return 'unlinked'
  }
  if (action === 'suspend' || action === 'unsuspend') {
    await db
      .updateTable('github_installations')
      .set({
        suspended_at:
          action === 'suspend'
            ? (installation.suspended_at ?? new Date(nowMs).toISOString())
            : null,
      })
      .where('installation_id', '=', installation.id)
      .execute()
    if (action === 'suspend') return 'suspended'
    await markWaitingSourcesDue(db, installation.id, nowMs)
    return 'unsuspended'
  }
  return 'ignored'
}

async function markPushedSourcesDue(
  db: Kysely<DB>,
  payload: unknown,
  nowMs: number,
): Promise<GitHubWebhookOutcome> {
  const parsed = pushEventSchema.safeParse(payload)
  if (!parsed.success || parsed.data.deleted) return 'ignored'
  const { ref, installation, repository } = parsed.data
  if (!ref.startsWith(BRANCH_REF)) return 'ignored'
  const linked = await db
    .selectFrom('github_installations')
    .select('installation_id')
    .where('installation_id', '=', installation.id)
    .executeTakeFirst()
  if (!linked) return 'ignored'
  const branch = ref.slice(BRANCH_REF.length)
  const now = new Date(nowMs).toISOString()
  await db
    .updateTable('skill_sources')
    .set({ next_check_at: now })
    .where((eb) =>
      eb.or([
        eb('installation_id', '=', installation.id),
        eb('installation_id', 'is', null),
      ]),
    )
    .where('follows', '=', 1)
    .where(
      sql<string>`lower(repository)`,
      '=',
      repository.full_name.toLowerCase(),
    )
    .where((eb) =>
      branch === repository.default_branch
        ? eb.or([eb('ref', '=', branch), eb('ref', 'is', null)])
        : eb('ref', '=', branch),
    )
    .where('next_check_at', '>', now)
    .execute()
  return 'checks-due'
}

const SUGGESTED_INSTALLATIONS = 10
const SUGGESTED_PAGES = 3
const SUGGESTED_REPOSITORIES = 500

export async function workspaceRepositorySuggestions(
  db: Kysely<DB>,
  config: Pick<GitHubAppConfig, 'appId' | 'privateKey'>,
  workspaceId: string,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  const installations = await db
    .selectFrom('github_installations')
    .select('installation_id')
    .where('workspace_id', '=', workspaceId)
    .where('suspended_at', 'is', null)
    .orderBy('linked_at')
    .limit(SUGGESTED_INSTALLATIONS)
    .execute()
  const lists = await Promise.all(
    installations.map(async ({ installation_id: installationId }) => {
      try {
        const { token } = await installationAccessToken(installationId, {
          config,
          fetcher,
        })
        return await listInstallationRepositories(
          token,
          fetcher,
          SUGGESTED_PAGES,
        )
      } catch (error) {
        logErrorDiagnostic('github_app.repositories', error, {
          installationId,
        })
        return []
      }
    }),
  )
  const byName = new Map(
    lists.flat().map((name) => [name.toLowerCase(), name] as const),
  )
  return [...byName.values()]
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
    .slice(0, SUGGESTED_REPOSITORIES)
}
