import { recordFileAccess } from '~/services/audit/access-log.server'
import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceTemplate,
  type McpServer,
  type RegisteredResourceTemplate,
} from '@modelcontextprotocol/server'
import { sql, type Kysely } from 'kysely'
import { env } from 'cloudflare:workers'
import { displayTitle } from '~/lib/display-title'
import { lowerEmail } from '~/lib/grant-emails.server'
import { grantMatchEmail } from '~/services/access.server'
import {
  visibleFiles,
  workspaceAccessRevokedSql,
  isHomeWorkspaceAdmin,
  type ShareableScope,
} from '~/modules/access'
import type { SessionUser } from '~/lib/user'
import type { DB } from '~/types/db'
import { nowIso } from '~/lib/datetime'
import { MAX_ARTIFACT_SOURCE_CHARS } from '~/services/artifact/artifact-readback.server'
import { getArtifactReadback } from '~/services/artifact/artifact-readback-service.server'
import {
  loadMcpUser,
  mcpUserAsSessionUser,
  type McpRequestContext,
} from './identity.server'
import { takeUserLimit } from './tool-support.server'
import { retryDetails } from '~/services/rate-limit.server'
import {
  devAppPort,
  devSandboxPort,
  SANDBOX_HOST,
  SANDBOX_DEV_SUFFIX,
  sandboxVersionIdentityFromHostname,
  isProduction,
  shareableUrl,
} from '~/lib/hosts'
import { assertNever } from '~/lib/assert-never'

const ARTIFACT_RESOURCE_UNAVAILABLE = 'Artifact resource is not available.'
const ARTIFACT_RESOURCE_UNSUPPORTED = 'Artifact resource type is not supported.'
const ARTIFACT_RESOURCE_TOO_LARGE =
  'Artifact resource exceeds the supported size.'
const ARTIFACT_RESOURCE_SOURCE_UNAVAILABLE =
  'Artifact resource content is unavailable.'
const ARTIFACT_RESOURCE_LIST_LIMIT = 50
const ARTIFACT_RESOURCE_SCAN_LIMIT = 100
const ARTIFACT_RESOURCE_VALIDATION_LIMIT = 10
const UTF8_BOM_BYTES = 3
const MAX_UTF8_BYTES_FOR_ARTIFACT_SOURCE =
  MAX_ARTIFACT_SOURCE_CHARS * 3 + UTF8_BOM_BYTES

function artifactResourceTemplate(appOrigin: string): string {
  return `${appOrigin.replace(/\/$/, '')}/a/{id}`
}

const RATE_LIMITED_WIRE_CODE = -32001

async function enforcePerUserLimit(ctx: McpRequestContext): Promise<void> {
  if ((await takeUserLimit(ctx)) === 'limited') {
    throw new ProtocolError(
      RATE_LIMITED_WIRE_CODE,
      'Artifact resource read is rate limited.',
      retryDetails(),
    )
  }
}

type SourceCursor = { updatedAt: string; id: string }

type SourcePage = {
  isWorkspaceAdmin: boolean
  cursor: SourceCursor | null
  limit: number
}

async function listedSources(
  db: Kysely<DB>,
  viewer: SessionUser,
  page: SourcePage,
) {
  const reach = { viewerUserId: viewer.id, workspaceId: viewer.workspaceId }
  const [inWorkspace, outside] = await Promise.all([
    newestSources(db, viewer, { kind: 'workspace', ...reach }, page),
    newestSources(db, viewer, { kind: 'outsideWorkspace', ...reach }, page),
  ])
  return [...inWorkspace, ...outside]
    .sort(
      (a, b) =>
        compareText(b.activity_at, a.activity_at) || compareText(b.id, a.id),
    )
    .slice(0, page.limit)
}

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function newestSources(
  db: Kysely<DB>,
  viewer: SessionUser,
  scope: ShareableScope,
  { isWorkspaceAdmin, cursor, limit }: SourcePage,
) {
  return visibleFiles(db, scope, nowIso())
    .innerJoin('versions', (join) =>
      join
        .onRef('versions.id', '=', 'shareables.current_version_id')
        .onRef('versions.shareable_id', '=', 'shareables.id'),
    )
    .select([
      'shareables.id',
      'shareables.name',
      'shareables.derived_title',
      'shareables.title_override',
      'shareables.updated_at',
      'shareables.activity_at',
      'shareables.visibility',
      'versions.artifact_kind',
      'versions.size_bytes',
    ])
    .where('versions.status', '=', 'published')
    .where('versions.artifact_kind', 'in', ['markdown_page', 'html_page'])
    .where('versions.size_bytes', '<=', MAX_UTF8_BYTES_FOR_ARTIFACT_SOURCE)
    .where((eb) =>
      eb.or([
        eb.and([
          eb('shareables.owner_user_id', '=', viewer.id),
          sql<boolean>`NOT ${workspaceAccessRevokedSql(
            sql.ref('shareables.workspace_id'),
            viewer.id,
          )}`,
        ]),
        eb.exists(
          eb
            .selectFrom('shareable_grants')
            .select('shareable_grants.shareable_id')
            .whereRef('shareable_grants.shareable_id', '=', 'shareables.id')
            .where(
              lowerEmail('shareable_grants.granted_email'),
              '=',
              grantMatchEmail(viewer),
            ),
        ),
        eb.and([
          eb('shareables.visibility', '!=', 'link'),
          eb.or([
            eb('shareables.workspace_id', '=', viewer.workspaceId),
            eb.exists(
              eb
                .selectFrom('project_members')
                .select('project_members.user_id')
                .whereRef(
                  'project_members.container_id',
                  '=',
                  'shareables.container_id',
                )
                .where('project_members.user_id', '=', viewer.id),
            ),
          ]),
        ]),
        ...(isWorkspaceAdmin
          ? [
              eb.and([
                eb('shareables.workspace_id', '=', viewer.workspaceId),
                eb('shareables.visibility', '=', 'link'),
              ]),
            ]
          : []),
      ]),
    )
    .$if(cursor !== null, (query) =>
      query.where(
        sql<boolean>`(shareables.activity_at, shareables.id) < (${cursor!.updatedAt}, ${cursor!.id})`,
      ),
    )
    .orderBy('shareables.activity_at', 'desc')
    .orderBy('shareables.id', 'desc')
    .limit(limit)
    .execute()
}

export function registerArtifactResource(
  server: McpServer,
  ctx: McpRequestContext,
): RegisteredResourceTemplate {
  const appOrigin = new URL(ctx.baseUrl).origin

  const artifactResource = server.registerResource(
    'artifact',
    new ResourceTemplate(artifactResourceTemplate(appOrigin), {
      list: async () => {
        await enforcePerUserLimit(ctx)

        const user = await loadMcpUser(ctx.db, ctx.identity.userId)
        if (!user) {
          throw new ProtocolError(
            ProtocolErrorCode.InternalError,
            'Artifact resource user is unavailable.',
          )
        }

        const viewer = mcpUserAsSessionUser(user)
        const isWorkspaceAdmin = await isHomeWorkspaceAdmin(
          ctx.db,
          viewer,
          viewer.workspaceId,
        )
        const resources: Array<{
          uri: string
          name: string
          title: string
          description: string
          mimeType: string
        }> = []
        let cursor: SourceCursor | null = null
        let scannedCount = 0
        let validationCount = 0

        while (
          resources.length < ARTIFACT_RESOURCE_LIST_LIMIT &&
          scannedCount < ARTIFACT_RESOURCE_SCAN_LIMIT
        ) {
          const pageSize = Math.min(
            ARTIFACT_RESOURCE_LIST_LIMIT,
            ARTIFACT_RESOURCE_SCAN_LIMIT - scannedCount,
          )
          const rows = await listedSources(ctx.db, viewer, {
            isWorkspaceAdmin,
            cursor,
            limit: pageSize,
          })
          if (rows.length === 0) break
          scannedCount += rows.length

          const rowsToValidate = rows
            .filter((row) => row.size_bytes > MAX_ARTIFACT_SOURCE_CHARS)
            .slice(0, ARTIFACT_RESOURCE_VALIDATION_LIMIT - validationCount)
          validationCount += rowsToValidate.length
          const validatedIds = new Set(
            (
              await Promise.all(
                rowsToValidate.map(async (row) => {
                  const readback = await getArtifactReadback(ctx.db, viewer, {
                    id: row.id,
                    baseUrl: ctx.baseUrl,
                  })
                  return readback.kind === 'ok' && !readback.data.truncated
                    ? row.id
                    : null
                }),
              )
            ).filter((id): id is string => id !== null),
          )

          for (const row of rows) {
            if (
              row.size_bytes > MAX_ARTIFACT_SOURCE_CHARS &&
              !validatedIds.has(row.id)
            )
              continue

            const uri = shareableUrl(
              appOrigin,
              row.id,
              row.visibility,
              isProduction(env),
              devAppPort(env),
            )
            const title = displayTitle({
              titleOverride: row.title_override,
              derivedTitle: row.derived_title,
              name: row.name,
            })
            resources.push({
              uri,
              // Some MCP clients still render `name` even when `title` is
              // present. Lead with the human-readable title and retain the
              // unique URI so name-keying clients do not collapse duplicates.
              name: `${title} — ${uri}`,
              title,
              description: `Current ${
                row.artifact_kind === 'markdown_page' ? 'Markdown' : 'HTML'
              } source from Artifact Share.`,
              mimeType:
                row.artifact_kind === 'markdown_page'
                  ? 'text/markdown'
                  : 'text/html',
            })
            if (resources.length === ARTIFACT_RESOURCE_LIST_LIMIT) break
          }

          const last = rows.at(-1)
          if (!last || rows.length < ARTIFACT_RESOURCE_LIST_LIMIT) break
          cursor = { updatedAt: last.activity_at, id: last.id }
        }

        return { resources }
      },
    }),
    {
      title: 'Artifact Share artifact',
      description:
        'Reads the current Markdown or HTML source of an Artifact Share artifact.',
    },
    async (uri) => {
      await enforcePerUserLimit(ctx)

      const id = artifactIdFromResourceUri(uri)
      if (id === null) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          ARTIFACT_RESOURCE_UNAVAILABLE,
        )
      }

      const user = await loadMcpUser(ctx.db, ctx.identity.userId)
      if (!user) {
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          'Artifact resource user is unavailable.',
        )
      }

      const result = await getArtifactReadback(
        ctx.db,
        mcpUserAsSessionUser(user),
        {
          id,
          baseUrl: ctx.baseUrl,
        },
      )

      switch (result.kind) {
        case 'ok':
          if (result.data.truncated) {
            throw new ProtocolError(
              ProtocolErrorCode.InvalidParams,
              ARTIFACT_RESOURCE_TOO_LARGE,
            )
          }
          recordFileAccess('artifact.view', id)
          return {
            contents: [
              {
                uri: uri.href,
                mimeType:
                  result.data.format === 'markdown'
                    ? 'text/markdown'
                    : 'text/html',
                text: result.data.content,
              },
            ],
          }
        case 'version-removed':
        case 'not-found':
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            ARTIFACT_RESOURCE_UNAVAILABLE,
          )
        case 'unsupported-kind':
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            ARTIFACT_RESOURCE_UNSUPPORTED,
          )
        case 'source-unavailable':
          throw new ProtocolError(
            ProtocolErrorCode.InternalError,
            ARTIFACT_RESOURCE_SOURCE_UNAVAILABLE,
          )
        default: {
          return assertNever(result)
        }
      }
    },
  )

  const metadata = {
    title: 'Artifact Share artifact',
    description:
      'Reads the current Markdown or HTML source of an Artifact Share artifact.',
  }
  const linkResourceOrigin = 'https://{identity}.artifactshare.link'
  server.registerResource(
    'artifact-link-root',
    new ResourceTemplate(`${linkResourceOrigin}/`, {
      list: undefined,
    }),
    metadata,
    artifactResource.readCallback,
  )
  server.registerResource(
    'artifact-link-content',
    new ResourceTemplate(`${linkResourceOrigin}/{+path}`, {
      list: undefined,
    }),
    metadata,
    artifactResource.readCallback,
  )
  const [name, origin] = isProduction(env)
    ? ['usercontent', `https://{identity}.${SANDBOX_HOST}`]
    : [
        'usercontent-development',
        `https://{identity}${SANDBOX_DEV_SUFFIX}:${devSandboxPort(env)}`,
      ]
  for (const [suffix, path] of [
    ['root', '/'],
    ['content', '/{+path}'],
  ]) {
    server.registerResource(
      `artifact-${name}-${suffix}`,
      new ResourceTemplate(`${origin}${path}`, { list: undefined }),
      metadata,
      artifactResource.readCallback,
    )
  }
  if (!isProduction(env)) {
    const developmentLinkResourceOrigin = `https://{identity}.localhost:${devAppPort(env)}`
    server.registerResource(
      'artifact-link-development-root',
      new ResourceTemplate(`${developmentLinkResourceOrigin}/`, {
        list: undefined,
      }),
      metadata,
      artifactResource.readCallback,
    )
    server.registerResource(
      'artifact-link-development-content',
      new ResourceTemplate(`${developmentLinkResourceOrigin}/{+path}`, {
        list: undefined,
      }),
      metadata,
      artifactResource.readCallback,
    )
  }
  return artifactResource
}

export function artifactIdFromResourceUri(uri: URL): string | null {
  const hostname = uri.hostname.toLowerCase()
  if (
    hostname.endsWith(`.${SANDBOX_HOST}`) ||
    hostname.endsWith(SANDBOX_DEV_SUFFIX)
  ) {
    const identity = sandboxVersionIdentityFromHostname(hostname, env)
    return uri.protocol === 'https:' &&
      uri.port === (isProduction(env) ? '' : String(devSandboxPort(env)))
      ? (identity?.shareableId ?? null)
      : null
  }
  if (uri.protocol === 'https:') {
    if (uri.port === '') {
      const viewerId = /^([a-z0-9]{10})\.artifactshare\.link$/.exec(
        hostname,
      )?.[1]
      if (viewerId && uri.pathname === '/') return viewerId
      const contentId =
        /^([a-z0-9]{10})--v-[a-f0-9]+\.artifactshare\.link$/.exec(hostname)?.[1]
      if (contentId) return contentId
    }
    if (uri.port === String(devAppPort(env))) {
      const developmentId = /^([a-z0-9]{10})\.localhost$/.exec(hostname)?.[1]
      if (developmentId) return developmentId
    }
  }
  const id = uri.pathname.startsWith('/a/')
    ? uri.pathname.slice('/a/'.length)
    : ''
  return id.length > 0 && !id.includes('/') ? id : null
}
