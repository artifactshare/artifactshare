import { recordFileAccess } from '~/services/audit/access-log.server'
import type {
  ANY_BODY_ERRORS,
  ANY_OPERATION_ERRORS,
  ErrorCode,
  OperationId,
  operations,
} from '@artifactshare/contract/v1'
import { env } from 'cloudflare:workers'
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import { nowIso } from '~/lib/datetime'
import { displayTitle } from '~/lib/display-title'
import { isFlagOn } from '~/lib/feature-flags.server'
import { devAppPort, isProduction, shareableUrl } from '~/lib/hosts'
import { installedApp } from '~/lib/installed-apps'
import {
  loadPublisherArtifact,
  type PublisherAuthority,
} from '~/modules/access'
import {
  clientOfInstalledApp,
  deleteShareable,
  getOrCreateInboxContainerId,
  listPublisherDestinations,
  setPublisherArtifactDestination,
} from '~/modules/organize'
import { publish, type PublishResult } from '~/modules/publish'
import { artifactIdForKey } from '~/services/artifact/artifact-keys.server'
import { fetchArtifactSource } from '~/services/content.server'
import { recordFirstArtifactPost } from '~/services/first-post-analytics.server'
import { saveMeeting } from '~/services/meeting/meetings.server'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import type { DB } from '~/types/db'
import type { Caller } from './caller.server'

type Operations = typeof operations

type Refused<Code extends ErrorCode> = {
  refused: Code
  details?: Record<string, unknown>
}

export type HandlerInput<Id extends OperationId> = {
  db: Kysely<DB>
  caller: Caller
  params: z.output<Operations[Id]['params']>
  body: Operations[Id] extends { body: { schema: infer Schema } }
    ? z.output<Schema>
    : undefined
  idempotencyKey: Operations[Id] extends { idempotent: true }
    ? string
    : undefined
}

export type Handlers = {
  [Id in OperationId]: (
    input: HandlerInput<Id>,
  ) => Promise<
    | { ok: z.input<Operations[Id]['response']> }
    | Refused<
        | Operations[Id]['errors'][number]
        | (typeof ANY_OPERATION_ERRORS)[number]
        | (Operations[Id] extends { body: object }
            ? (typeof ANY_BODY_ERRORS)[number]
            : never)
      >
  >
}

type PublishRefusal = Exclude<
  Exclude<PublishResult, { kind: 'static-site-update-ok' }>,
  { kind: 'ok' }
>

function refusedPublish(result: PublishRefusal) {
  const { kind } = result
  if (kind === 'version-conflict')
    return {
      refused: kind,
      details: { current_version_id: result.currentVersionId },
    }
  if (kind === 'not-found' || kind === 'quota-exceeded')
    return { refused: kind }
  if (
    kind === 'workspace-access-revoked' ||
    kind === 'contributor-limit-exceeded'
  )
    return { refused: 'posting-not-allowed' as const }
  console.error('api_v1_publish_failed', { kind })
  return { refused: 'service-error' as const }
}

const textFile = (name: string, format: 'markdown' | 'html', text: string) => {
  const [extension, type] =
    format === 'html' ? ['.html', 'text/html'] : ['.md', 'text/markdown']
  return {
    kind: 'file' as const,
    path: name.endsWith(extension) ? name : `${name}${extension}`,
    bytes: new Blob([text], { type }),
    mediaType: type,
  }
}

async function appActor(db: Kysely<DB>, { appId, user }: Caller) {
  const name = installedApp(appId)?.name
  if (!name || checkUploadAccess(user).kind !== 'allowed') return null
  return {
    kind: 'app' as const,
    user: { ...user, kind: 'human' as const },
    channel: { via: 'api' as const },
    authority: {
      kind: 'app' as const,
      appId,
      workspaceId: user.workspaceId,
      publisherClientId: await clientOfInstalledApp(db, user, {
        id: appId,
        name,
      }),
    },
  }
}

const authorityOf = ({ appId, user }: Caller): PublisherAuthority => ({
  kind: 'app',
  appId,
  workspaceId: user.workspaceId,
})

type ReadArtifact =
  | { ok: z.input<Operations['getArtifact']['response']> }
  | { refused: 'not-found' }

async function readArtifact(
  db: Kysely<DB>,
  caller: Caller,
  id: string,
): Promise<ReadArtifact> {
  const row = await loadPublisherArtifact(
    db,
    caller.user.id,
    authorityOf(caller),
    id,
  )
  if (!row?.current_version_id) return { refused: 'not-found' }
  return {
    ok: {
      id: row.id,
      title: displayTitle({
        name: row.name,
        derivedTitle: row.derived_title,
        titleOverride: row.title_override,
      }),
      url: shareableUrl(
        env.BETTER_AUTH_URL,
        row.id,
        row.visibility,
        isProduction(env),
        devAppPort(env),
      ),
      format: row.artifact_kind === 'html_page' ? 'html' : 'markdown',
      version_id: row.current_version_id,
      visibility: row.visibility,
      project_id: row.container_id,
    },
  }
}

export const handlers: Handlers = {
  async getConnection({ caller: { appId, scopes, user } }) {
    return {
      ok: {
        app: { id: appId },
        person: { id: user.id, email: user.email, name: user.name },
        workspace: {
          id: user.workspaceId,
          name: user.workspaceName,
          domain: user.hd,
        },
        scopes: [...scopes],
        features: {
          meetings: await isFlagOn('meetings', {
            workspaceId: user.workspaceId,
          }),
        },
      },
    }
  },

  async createArtifact({ db, caller, body, idempotencyKey }) {
    const { user } = caller
    const earlier = async () => {
      const id = await artifactIdForKey(db, {
        ownerUserId: user.id,
        containerId: await getOrCreateInboxContainerId(
          db,
          user.workspaceId,
          user.id,
          nowIso(),
        ),
        stableKey: idempotencyKey,
      })
      if (id === null) return null
      const artifact = await readArtifact(db, caller, id)
      return 'ok' in artifact
        ? artifact
        : { refused: 'idempotency-key-used' as const }
    }
    const made = await earlier()
    if (made) return made
    const actor = await appActor(db, caller)
    if (!actor) return { refused: 'posting-not-allowed' }
    const result = await publish({
      db,
      actor,
      destination: { kind: 'home' },
      target: { kind: 'create' },
      content: textFile(body.name, body.format, body.content),
      idempotencyKey,
      notify: { slack: false },
    })
    if (result.kind === 'key-conflict')
      return (await earlier()) ?? { refused: 'service-error' }
    if (result.kind === 'invalid-path')
      return {
        refused: 'invalid-request',
        details: {
          issues: [
            { path: 'name', message: 'The name has unsupported characters.' },
          ],
        },
      }
    if (result.kind !== 'ok') {
      const refusal = refusedPublish(result)
      return refusal.refused === 'not-found' ||
        refusal.refused === 'version-conflict'
        ? { refused: 'service-error' }
        : { refused: refusal.refused }
    }
    await recordFirstArtifactPost(db, user, { channel: 'api', sendToGa: true })
    const artifact = await readArtifact(db, caller, result.id)
    return 'ok' in artifact ? artifact : { refused: 'service-error' }
  },

  async createArtifactVersion({ db, caller, params, body }) {
    const current = await readArtifact(db, caller, params.id)
    if ('refused' in current) return current
    const actor = await appActor(db, caller)
    if (!actor) return { refused: 'posting-not-allowed' }
    const result = await publish({
      db,
      actor,
      target: {
        kind: 'update',
        artifactId: params.id,
        expectedVersionId: body.expected_version,
      },
      content: textFile('file', current.ok.format, body.content),
    })
    return result.kind === 'ok'
      ? readArtifact(db, caller, params.id)
      : refusedPublish(result)
  },

  getArtifact: ({ db, caller, params }) => readArtifact(db, caller, params.id),

  async getArtifactContent({ db, caller, params }) {
    const row = await loadPublisherArtifact(
      db,
      caller.user.id,
      authorityOf(caller),
      params.id,
    )
    if (!row?.current_version_id || !row.r2_key) return { refused: 'not-found' }
    const source = await fetchArtifactSource(row.r2_key)
    if (source.kind !== 'ok') return { refused: 'service-unavailable' }
    recordFileAccess('artifact.view', params.id)
    return { ok: { version_id: row.current_version_id, content: source.body } }
  },

  async deleteArtifact({ db, caller, params }) {
    const { kind } = await deleteShareable(db, caller.user, params.id, {
      publisherAuthority: authorityOf(caller),
    })
    if (kind === 'ok') return { ok: { id: params.id } }
    return { refused: kind === 'not-found' ? kind : 'service-error' }
  },

  async listProjects({ db, caller: { appId, user } }) {
    const name = installedApp(appId)?.name
    if (!name) return { refused: 'insufficient-scope' }
    const clientId = await clientOfInstalledApp(db, user, { id: appId, name })
    const chooseUrl = new URL(
      `/destinations/${encodeURIComponent(clientId)}`,
      env.BETTER_AUTH_URL,
    )
    chooseUrl.searchParams.set('account', user.id)
    const projects = await listPublisherDestinations(db, user, clientId)
    return {
      ok: {
        items: projects.map((project) => ({
          id: project.projectId,
          name: project.name,
          base_visibility: project.baseVisibility,
          has_guests: project.hasGuests,
          slack_channel: project.slackChannel,
          can_post: project.canPost,
        })),
        next_cursor: null,
        choose_url: chooseUrl.href,
      },
    }
  },

  async setArtifactLocation({ db, caller, params, body }) {
    const { kind } = await setPublisherArtifactDestination(
      db,
      caller.user,
      authorityOf(caller),
      params.id,
      body.project_id,
      { slackNotify: body.notify },
    )
    if (kind === 'ok') return readArtifact(db, caller, params.id)
    return {
      refused: kind === 'invalid-destination' ? 'project-not-allowed' : kind,
    }
  },

  async setArtifactMeeting({ db, caller, params, body }) {
    const { id, workspaceId } = caller.user
    if (!(await isFlagOn('meetings', { workspaceId })))
      return { refused: 'feature-unavailable' }
    return (await saveMeeting(db, id, authorityOf(caller), params.id, body))
      ? { ok: { artifact_id: params.id } }
      : { refused: 'not-found' }
  },
}
