import type {
  ANY_OPERATION_ERRORS,
  ErrorCode,
  OperationId,
  operations,
} from '@artifactshare/contract/v1'
import { env } from 'cloudflare:workers'
import type { Kysely } from 'kysely'
import type { z } from 'zod'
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
  listPublisherDestinations,
  setPublisherArtifactDestination,
} from '~/modules/organize'
import { fetchArtifactSource } from '~/services/content.server'
import { saveMeeting } from '~/services/meeting/meetings.server'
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
}

export type Handlers = {
  [Id in OperationId]: (
    input: HandlerInput<Id>,
  ) => Promise<
    | { ok: z.input<Operations[Id]['response']> }
    | Refused<
        Operations[Id]['errors'][number] | (typeof ANY_OPERATION_ERRORS)[number]
      >
  >
}

const authorityOf = ({ appId, user }: Caller): PublisherAuthority => ({
  kind: 'app',
  appId,
  workspaceId: user.workspaceId,
})

async function readArtifact(db: Kysely<DB>, caller: Caller, id: string) {
  const row = await loadPublisherArtifact(
    db,
    caller.user.id,
    authorityOf(caller),
    id,
  )
  if (!row?.current_version_id) return { refused: 'not-found' as const }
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
      format:
        row.artifact_kind === 'html_page'
          ? ('html' as const)
          : ('markdown' as const),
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
    return source.kind === 'ok'
      ? { ok: { version_id: row.current_version_id, content: source.body } }
      : { refused: 'service-unavailable' }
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
