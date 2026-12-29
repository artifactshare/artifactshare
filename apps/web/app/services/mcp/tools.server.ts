import { missingImagesField } from '~/lib/image-parts'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import {
  AUDIENCE_CHANGE_NOT_ALLOWED,
  LINK_SHARING_DISABLED,
} from '~/lib/api-errors'
import { registerProjectTools } from './project-tools.server'
import { registerSkillTools } from './skill-tools.server'
import {
  registerCommentTools,
  type CommentMutationOptions,
} from './comment-tools.server'
import {
  toolDescription,
  mcpOutputField,
  type ToolTextResult,
  textContent,
  jsonResult,
  toolError,
  perUserLimit,
  perWorkspaceLimit,
  unresolvedUserError,
  artifactNotViewableError,
  permissionError,
  shareUrl,
  scopeLabel,
  READ_ONLY_ANNOTATIONS,
  PUBLIC_DESTRUCTIVE_ANNOTATIONS,
  PUBLIC_IDEMPOTENT_DESTRUCTIVE_ANNOTATIONS,
} from './tool-support.server'

import { workspaceSearchIndexes } from '../search-index/indexes.server'
import type { McpServer } from '@modelcontextprotocol/server'
import {
  ArtifactAppendRequestSchema,
  ArtifactDeleteResponseSchema,
  ArtifactReadResponseSchema,
  ArtifactsListResponseSchema,
  ArtifactUploadResponseSchema,
  ArtifactVersionUpdateResponseSchema,
  SkillCheckSchema,
  CliEditRequestSchema,
  CliEditResponseSchema,
  ArtifactIdParamsSchema,
  ArtifactIncludeSchema,
  ArtifactVersionSchema,
  ArtifactReadQuerySchema,
  ArtifactsListEntrySchema,
  ArtifactsListQuerySchema,
  VisibilitySchema,
} from '@artifactshare/contract'
import { z } from 'zod'
import { CONNECT_AI_AGENTS_ANCHOR } from '~/lib/connect-link'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import { clipCodePoints } from '~/lib/text-length'
import { APEX_HOST, skillPageUrl } from '~/lib/hosts'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import {
  visibilityForNewArtifact,
  type Visibility,
} from '~/lib/shareable-types'
import { isOrgWorkspace } from '~/lib/user'
import { DEFAULT_LOCALE, isSupportedLocale } from '~/i18n/messages'
import { computeTextSha256 } from '~/lib/sha256'
import { isoMsAgo } from '~/lib/datetime'
import {
  editShareableSettings,
  updateShareableMetadata,
  type EditShareableSettingsResult,
  deleteShareable,
} from '~/modules/organize'
import { deleteArtifactSuccessBody } from '~/services/cli/project-responses.server'
import {
  payloadFromMcpEditArgs,
  wireMoveAudience,
} from '~/services/cli/shareable-settings-responses.server'
import {
  getOwnedShareableSummary,
  type OwnedShareableSummary,
} from '~/services/owned-shareables.server'
import { publish } from '~/modules/publish'
import type {
  CreateVersionResult,
  UploadShareableResult,
} from '~/modules/publish'
import { loadCommentAccess, loadShareableViewAccess } from '~/modules/comment'
import {
  loadMcpUser,
  mcpUserAsSessionUser,
  type McpRequestContext,
  type McpUser,
} from './identity.server'
import { findRecentPublish, recordArtifactPost } from './posts.server'
import { ARTIFACT_PREVIEW_TEMPLATE_URI } from './preview-widget.server'
import { getArtifactReadback } from '~/services/artifact/artifact-readback-service.server'
import { recordFirstArtifactPost } from '~/services/first-post-analytics.server'
import { actorFrom, type Actor } from '~/modules/access'
import {
  isArtifactsSearch,
  searchCliArtifacts,
  listCliArtifacts,
} from '~/services/cli/cli-artifacts.server'
import { slackReauthorizationWarnings } from '~/services/slack/slack-notifications.server'
import { buildUpgradeRequest } from '~/services/upgrade-request.server'
import { assertNever } from '~/lib/assert-never'
import {
  recordSkillCheck,
  type SkillWriter,
} from '~/services/skill/skill-check.server'
import { readSkillRunOutput } from '~/services/skill/skill-run-outputs.server'
import { env } from 'cloudflare:workers'

export {
  capSource,
  singleFileFormat,
  toAgentCommentThread as toMcpCommentThread,
} from '~/services/artifact/artifact-readback.server'

type Format = 'html' | 'markdown'

/**
 * `share_artifact`'s display title. The cap belongs to the tool's declared
 * input, so a caller reading tools/list sees the same bound the handler
 * applies: a longer title is trimmed and truncated, never rejected.
 */
const titleOverrideInput = z
  .string()
  .optional()
  .transform((value) =>
    value === undefined
      ? undefined
      : clipCodePoints(value, MAX_TITLE_OVERRIDE_LENGTH),
  )

const OUTPUT_REF_INPUT = z
  .string()
  .min(1)
  .optional()
  .describe(
    'An output_ref from run_skill_script, in place of content: the file the script wrote becomes the source. It works for 24 hours, for the user who ran the script.',
  )

function contentInput(ctx: McpRequestContext, description: string) {
  const content = z.string().min(1).describe(description)
  return ctx.skillsEnabled ? content.optional() : content
}

function outputRefInput(ctx: McpRequestContext): {
  output_ref: typeof OUTPUT_REF_INPUT
} {
  return (ctx.skillsEnabled ? { output_ref: OUTPUT_REF_INPUT } : {}) as {
    output_ref: typeof OUTPUT_REF_INPUT
  }
}

const WITHOUT_SKILL_INPUT = z
  .boolean()
  .optional()
  .describe(
    'true when the user asked for this version to be written without any skill. The version is then not tied to a skill read earlier.',
  )

const FOLLOWED_SKILL_INPUT = z
  .string()
  .min(1)
  .optional()
  .describe(
    'The skill_id of the skill this version was written with, from get_skill. Pass it whenever you followed a skill: when it is omitted, the version is tied to the skill read last, which is wrong if you read others in between. A file shared by output_ref is always tied to the skill whose script wrote it.',
  )

function followedSkillInput(ctx: McpRequestContext): {
  skill_id: typeof FOLLOWED_SKILL_INPUT
} {
  return (ctx.skillsEnabled ? { skill_id: FOLLOWED_SKILL_INPUT } : {}) as {
    skill_id: typeof FOLLOWED_SKILL_INPUT
  }
}

function withoutSkillInput(ctx: McpRequestContext): {
  without_skill: typeof WITHOUT_SKILL_INPUT
} {
  return (ctx.skillsEnabled ? { without_skill: WITHOUT_SKILL_INPUT } : {}) as {
    without_skill: typeof WITHOUT_SKILL_INPUT
  }
}

const IDEMPOTENCY_WINDOW_MS = 10 * 60_000
const CONNECT_AI_AGENTS_URL = `https://${APEX_HOST}/connect#${CONNECT_AI_AGENTS_ANCHOR}`

const SKILL_CHECK_SKILL_OUTPUT = z.object({
  skill_id: z.string(),
  name: z.string(),
  version: z.number(),
})

const SKILL_CHECK_OUTPUT = mcpOutputField(
  z.object({
    status: SkillCheckSchema.shape.status,
    used: SKILL_CHECK_SKILL_OUTPUT.optional(),
    expected: SKILL_CHECK_SKILL_OUTPUT.optional(),
    message: z.string(),
  }),
  SkillCheckSchema,
).optional()

const ARTIFACT_OUTPUT_SCHEMA = {
  id: mcpOutputField(z.string(), ArtifactUploadResponseSchema.shape.id),
  share_url: mcpOutputField(
    z.string(),
    ArtifactUploadResponseSchema.shape.shareUrl,
  ),
  title: z.string().nullable(),
  visibility: VisibilitySchema,
  link_expires_at: mcpOutputField(
    z.string().nullable(),
    ArtifactUploadResponseSchema.shape.link_expires_at.unwrap(),
  ),
  visibility_label: z.string(),
  warnings: ArtifactUploadResponseSchema.shape.warnings,
  missing_images: ArtifactUploadResponseSchema.shape.missing_images,
  skill_check: SKILL_CHECK_OUTPUT,
}

const UPDATE_OUTPUT_SCHEMA = {
  id: mcpOutputField(z.string(), ArtifactUploadResponseSchema.shape.id),
  share_url: mcpOutputField(
    z.string(),
    ArtifactVersionUpdateResponseSchema.shape.shareUrl.unwrap(),
  ),
  title: z.string().nullable(),
  visibility: VisibilitySchema.nullable(),
  link_expires_at: mcpOutputField(
    z.string().nullable(),
    ArtifactUploadResponseSchema.shape.link_expires_at.unwrap(),
  ),
  visibility_label: z.string().nullable(),
  version_id: mcpOutputField(
    z.string(),
    ArtifactVersionUpdateResponseSchema.shape.versionId,
  ),
  missing_images: ArtifactUploadResponseSchema.shape.missing_images,
  skill_check: SKILL_CHECK_OUTPUT,
}

const LIST_OUTPUT_SCHEMA = {
  total: z
    .object({
      value: mcpOutputField(
        z.number(),
        ArtifactsListResponseSchema.shape.total.unwrap().shape.value,
      ),
      relation: z.enum(['eq', 'gte']),
    })
    .optional(),
  search_hint: ArtifactsListResponseSchema.shape.search_hint,
  artifacts: z.array(
    z.object({
      id: mcpOutputField(z.string(), ArtifactsListEntrySchema.shape.id),
      title: ArtifactsListEntrySchema.shape.title,
      share_url: mcpOutputField(
        z.string(),
        ArtifactsListEntrySchema.shape.share_url,
      ),
      visibility: ArtifactsListEntrySchema.shape.visibility,
      link_expires_at: mcpOutputField(
        z.string().nullable(),
        ArtifactsListEntrySchema.shape.link_expires_at.unwrap(),
      ),
      visibility_label: z.string(),
      updated_at: mcpOutputField(
        z.string(),
        ArtifactsListEntrySchema.shape.updated_at,
      ),
      project_id: mcpOutputField(
        z.string().nullable(),
        ArtifactsListEntrySchema.shape.project_id,
      ),
      owner_user_id: ArtifactsListEntrySchema.shape.owner_user_id,
      owner_email: ArtifactsListEntrySchema.shape.owner_email,
      artifact_kind: z.string(),
      excerpt: ArtifactsListEntrySchema.shape.excerpt,
      group_size: mcpOutputField(
        z.number(),
        ArtifactsListEntrySchema.shape.group_size.unwrap(),
      ).optional(),
      group_size_relation: ArtifactsListEntrySchema.shape.group_size_relation,
    }),
  ),
  has_more: ArtifactsListResponseSchema.shape.has_more,
  next_cursor: ArtifactsListResponseSchema.shape.next_cursor,
}

const VERSION_ITEM_SCHEMA = mcpOutputField(
  z.object({
    version_id: z.string(),
    label: z.string().optional(),
    status: z.string(),
    size_bytes: z.number(),
    created_at: z.string(),
    published_at: z.string().nullable(),
    is_current: z.boolean(),
    creator: z
      .object({
        kind: z.enum(['human', 'agent']),
        name: z.string(),
        email: z.string().nullable(),
        agent_profile_id: z.string().nullable(),
      })
      .nullable(),
  }),
  ArtifactVersionSchema,
)

const GET_ARTIFACT_OUTPUT_SCHEMA = {
  id: mcpOutputField(z.string(), ArtifactReadResponseSchema.shape.id),
  share_url: mcpOutputField(
    z.string(),
    ArtifactReadResponseSchema.shape.share_url,
  ),
  title: ArtifactReadResponseSchema.shape.title,
  visibility: ArtifactReadResponseSchema.shape.visibility,
  version_id: mcpOutputField(
    z.string(),
    ArtifactReadResponseSchema.shape.version_id,
  ),
  format: ArtifactReadResponseSchema.shape.format,
  content: mcpOutputField(z.string(), ArtifactReadResponseSchema.shape.content),
  size_bytes: mcpOutputField(
    z.number(),
    ArtifactReadResponseSchema.shape.size_bytes,
  ),
  truncated: mcpOutputField(
    z.boolean(),
    ArtifactReadResponseSchema.shape.truncated,
  ),
  next_offset: mcpOutputField(
    z.number().nullable(),
    ArtifactReadResponseSchema.shape.next_offset,
  ),
  link_expires_at: mcpOutputField(
    z.string().nullable(),
    ArtifactReadResponseSchema.shape.link_expires_at.unwrap(),
  ),
  versions: z.array(VERSION_ITEM_SCHEMA).optional(),
  versions_has_more: ArtifactReadResponseSchema.shape.versions_has_more,
}

const PREVIEW_OUTPUT_SCHEMA = {
  id: mcpOutputField(z.string(), ArtifactUploadResponseSchema.shape.id),
  share_url: mcpOutputField(
    z.string(),
    ArtifactUploadResponseSchema.shape.shareUrl,
  ),
  title: z.string().nullable(),
  artifact_kind: z.string(),
  locale: z.string(),
}
const CLI_EDIT_ARTIFACT_FIELDS = CliEditResponseSchema.shape.artifact.shape
const CLI_EDIT_SHARE_FIELDS = CliEditResponseSchema.shape.share.shape

const EDIT_OUTPUT_SCHEMA = {
  id: mcpOutputField(z.string(), CLI_EDIT_ARTIFACT_FIELDS.id),
  share_url: mcpOutputField(
    z.string(),
    CLI_EDIT_ARTIFACT_FIELDS.url.unwrap().unwrap(),
  ),
  title: CliEditResponseSchema.shape.title,
  visibility: CLI_EDIT_SHARE_FIELDS.visibility,
  visibility_label: z.string(),
  project_id: z.string().nullable(),
  audience: CLI_EDIT_SHARE_FIELDS.audience,
}

const DELETE_OUTPUT_SCHEMA = {
  id: mcpOutputField(z.string(), ArtifactDeleteResponseSchema.shape.id),
  deleted: mcpOutputField(
    z.boolean(),
    ArtifactDeleteResponseSchema.shape.deleted,
  ),
}

const WHOAMI_OUTPUT_SCHEMA = {
  connected: z.boolean(),
  user_id: z.string(),
  scopes: z.array(z.string()),
  auth_mode: z.enum(['oauth', 'dev']),
  workspace: z
    .object({
      id: z.string(),
      name: z.string(),
      domain: z.string().nullable(),
    })
    .nullable(),
  plan: z.string().nullable(),
  storage: z
    .object({
      used_bytes: z.number(),
      quota_bytes: z.number(),
      remaining_bytes: z.number(),
    })
    .nullable(),
  can_publish: z.boolean(),
}

export function registerArtifactTools(
  server: McpServer,
  ctx: McpRequestContext,
): void {
  let userPromise: Promise<McpUser | null> | undefined
  const getUser = () => {
    if (!userPromise) {
      userPromise = loadMcpUser(ctx.db, ctx.identity.userId).catch((err) => {
        userPromise = undefined
        throw err
      })
    }
    return userPromise
  }
  const commentMutationOptions: CommentMutationOptions = {
    waitUntil: (promise: Promise<unknown>) =>
      ctx.executionContext.waitUntil(promise),
  }

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description: toolDescription(
        'Return the connected workspace, plan, remaining storage, and whether publishing is allowed. Call this right after connecting to ground the conversation.',
      ),
      outputSchema: z.object(WHOAMI_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) {
        return jsonResult({
          connected: true,
          user_id: ctx.identity.userId,
          scopes: ctx.identity.scopes,
          auth_mode: ctx.identity.mode,
          workspace: null,
          plan: null,
          storage: null,
          can_publish: false,
        })
      }
      const permission = await checkUploadAccess(user)
      return jsonResult({
        connected: true,
        user_id: user.id,
        scopes: ctx.identity.scopes,
        auth_mode: ctx.identity.mode,
        workspace: {
          id: user.workspaceId,
          name: user.workspaceName,
          domain: user.hd,
        },
        plan: user.plan,
        storage: {
          used_bytes: user.storageUsedBytes,
          quota_bytes: user.storageQuotaBytes,
          remaining_bytes: Math.max(
            user.storageQuotaBytes - user.storageUsedBytes,
            0,
          ),
        },
        can_publish: permission.kind === 'allowed',
      })
    },
  )

  server.registerTool(
    'share_artifact',
    {
      title: 'Share artifact',
      description: toolDescription(
        `Share one HTML or Markdown document from the content input and return its stable Artifact Share link. Images must be embedded as base64 data URIs; local image files can be sent with the CLI, and missing_images lists the ones the Markdown refers to.${ctx.skillsEnabled ? ' To share a file run_skill_script wrote, pass its output_ref instead of content.' : ''} The visibility input controls who can view the artifact, and project_id files it under an existing project.`,
      ),
      outputSchema: z.object(ARTIFACT_OUTPUT_SCHEMA),
      annotations: PUBLIC_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z.object({
        content: contentInput(
          ctx,
          'The full HTML or Markdown source to share. Do not pass a local file path; MCP cannot read the user’s filesystem.',
        ),
        ...outputRefInput(ctx),
        ...followedSkillInput(ctx),
        ...withoutSkillInput(ctx),
        title: titleOverrideInput.describe(
          'Display title. Defaults to the title found in the content.',
        ),
        format: z
          .enum(['html', 'markdown'])
          .optional()
          .describe('Content format. Inferred from the content when omitted.'),
        visibility: VisibilitySchema.extract([
          'workspace',
          'project',
          'private',
          'link',
        ])
          .optional()
          .describe(
            'Who can view it. "workspace" = everyone in the company; "project" = members of the project, following its sharing scope (requires project_id); "private" = only the people listed in grant_emails; "link" = anyone with the URL. When omitted, an artifact in a project uses "project"; an unfiled artifact defaults to workspace for an organization account and private for a personal account, or private when grant_emails is set.',
          ),
        link_expires_at: z
          .string()
          .nullable()
          .optional()
          .describe(
            'For link visibility, a future RFC3339 UTC timestamp sets a finite expiry, null means unlimited expiry, and omission uses the workspace default.',
          ),
        grant_emails: z
          .array(z.string())
          .optional()
          .describe(
            'Email addresses to share with. In a project they are added on top of the project audience; set visibility to "private" to share with only these people.',
          ),
        project_id: z
          .string()
          .optional()
          .describe(
            'File the artifact under this project (from list_projects). Omit to leave it in the unfiled inbox. It then follows the project sharing scope unless you set visibility; grant_emails add people without narrowing the project audience.',
          ),
        slack_notify: z
          .boolean()
          .optional()
          .describe(
            'When Slack notifications are configured for the destination project, notify the channel by default; pass false only when the user explicitly does not want a notification.',
          ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const permission = await checkUploadAccess(user)
      if (permission.kind !== 'allowed') return permissionError(permission)
      const wsLimited = await perWorkspaceLimit(ctx, user.workspaceId)
      if (wsLimited) return wsLimited
      const source = await artifactSource(user, args)
      if (source.kind === 'error') return source.error
      const { content } = source

      const format = inferFormat(content, args.format ?? source.format)
      const grantEmails = args.grant_emails ?? []
      const containerId = args.project_id ?? null
      if (args.visibility === 'project' && !containerId) {
        return projectVisibilityWithoutProjectError()
      }
      const visibility: Visibility = visibilityForNewArtifact({
        requested: args.visibility,
        grantedEmailCount: grantEmails.length,
        isOrg: isOrgWorkspace(user),
        containerKind: containerId ? 'project' : 'inbox',
      })
      const title = args.title

      const contentHash = await publishContentHash({
        format,
        visibility,
        grantEmails,
        title,
        content,
        containerId,
        linkExpiresAt: args.link_expires_at,
      })
      const twin = await findRecentPublish(ctx.db, {
        userId: user.id,
        contentHash,
        since: isoMsAgo(IDEMPOTENCY_WINDOW_MS),
      }).catch((err) => {
        logErrorDiagnostic('mcp_idempotency_lookup_failed', err)
        return null
      })
      if (twin) {
        return existingArtifactResult(ctx, user, twin.shareableId, visibility)
      }

      const file = buildArtifactFile(content, format)
      const result = await publish({
        actor: mcpActor(ctx, user),
        db: ctx.db,
        target: { kind: 'create' },
        destination: containerId
          ? { kind: 'project', id: containerId }
          : { kind: 'home' },
        content: {
          kind: 'file',
          path: file.name,
          bytes: file,
          mediaType: file.type,
        },
        visibility,
        grantEmails,
        notify: { slack: args.slack_notify !== false },
        ...(args.link_expires_at !== undefined
          ? { linkExpiresAt: args.link_expires_at }
          : {}),
      })
      if (
        result.kind === 'forbidden' ||
        result.kind === 'expected-version-required'
      ) {
        return unresolvedUserError()
      }
      if (result.kind !== 'ok') {
        return uploadError(ctx, user, result, containerId)
      }
      await recordFirstArtifactPost(ctx.db, user, {
        channel: 'mcp',
        sendToGa: true,
        waitUntil: (promise) => ctx.executionContext.waitUntil(promise),
      })

      try {
        await recordArtifactPost(ctx.db, {
          shareableId: result.id,
          userId: user.id,
          workspaceId: user.workspaceId,
          clientId: ctx.identity.clientId,
          action: 'publish',
          contentHash,
        })
      } catch (err) {
        logErrorDiagnostic('mcp_publish_record_failed', err, {
          shareable_id: result.id,
        })
      }
      let resolvedTitle: string | null = title || null
      try {
        if (title) {
          await updateShareableMetadata(
            ctx.db,
            { id: user.id, workspaceId: user.workspaceId },
            result.id,
            { titleOverride: title },
          )
        }
        const summary = await getOwnedShareableSummary(ctx.db, user, result.id)
        if (summary) resolvedTitle = summary.title
      } catch (err) {
        logErrorDiagnostic('mcp_publish_enrichment_failed', err, {
          shareable_id: result.id,
        })
      }
      const skillCheck = await recordSkillCheck(
        ctx.db,
        skillWriter(user, args.skill_id),
        {
          artifactId: result.id,
          versionId: result.versionId,
          withoutSkill: args.without_skill === true,
          runId: source.runId,
        },
      )
      return jsonResult({
        id: result.id,
        share_url: shareUrl(ctx.baseUrl, result.id, visibility),
        title: resolvedTitle,
        visibility,
        link_expires_at: result.linkExpiresAt,
        visibility_label: scopeLabel(visibility, user.locale),
        ...(slackReauthorizationWarnings(
          result.slackNotificationSuppressed,
          user.locale,
        )
          ? {
              warnings: slackReauthorizationWarnings(
                result.slackNotificationSuppressed,
                user.locale,
              ),
            }
          : {}),
        ...missingImagesField(result.missingImages),
        ...(skillCheck ? { skill_check: skillCheck } : {}),
      })
    },
  )

  server.registerTool(
    'update_artifact',
    {
      title: 'Update artifact',
      description: toolDescription(
        `Replace an existing artifact with a new HTML or Markdown version while keeping the same share link. The content input must contain the complete new source${ctx.skillsEnabled ? '; to use a file run_skill_script wrote, pass its output_ref instead' : ''}. Images a Markdown artifact already has stay when the new source still refers to them by the same path. Use an artifact id returned by share_artifact or list_artifacts.`,
      ),
      outputSchema: z.object(UPDATE_OUTPUT_SCHEMA),
      annotations: PUBLIC_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z.object({
        id: ArtifactIdParamsSchema.shape.id.describe(
          'The artifact id from share_artifact or list_artifacts.',
        ),
        content: contentInput(
          ctx,
          'The new HTML or Markdown source for this artifact. Do not pass a local file path; MCP cannot read the user’s filesystem.',
        ),
        ...outputRefInput(ctx),
        ...followedSkillInput(ctx),
        ...withoutSkillInput(ctx),
        format: z
          .enum(['html', 'markdown'])
          .optional()
          .describe('Content format. Inferred from the content when omitted.'),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const permission = await checkUploadAccess(user)
      if (permission.kind !== 'allowed') return permissionError(permission)
      const wsLimited = await perWorkspaceLimit(ctx, user.workspaceId)
      if (wsLimited) return wsLimited
      const source = await artifactSource(user, args)
      if (source.kind === 'error') return source.error
      const { content } = source

      const format = inferFormat(content, args.format ?? source.format)
      const file = buildArtifactFile(content, format)
      const result = await publish({
        actor: mcpActor(ctx, user),
        db: ctx.db,
        target: { kind: 'update', artifactId: args.id },
        content: {
          kind: 'file',
          path: file.name,
          bytes: file,
          mediaType: file.type,
        },
        waitUntil: (promise) => ctx.executionContext.waitUntil(promise),
      })
      if (
        result.kind === 'forbidden' ||
        result.kind === 'expected-version-required'
      ) {
        return artifactNotFoundError()
      }
      if (result.kind !== 'ok') return versionError(result)

      try {
        await recordArtifactPost(ctx.db, {
          shareableId: args.id,
          userId: user.id,
          workspaceId: user.workspaceId,
          clientId: ctx.identity.clientId,
          action: 'update',
          contentHash: await computeTextSha256(`${format}\n${content}`),
        })
      } catch (err) {
        logErrorDiagnostic('mcp_update_record_failed', err, {
          shareable_id: args.id,
        })
      }

      let summary: OwnedShareableSummary | null = null
      try {
        summary = await getOwnedShareableSummary(ctx.db, user, args.id)
      } catch (err) {
        logErrorDiagnostic('mcp_update_summary_failed', err, {
          shareable_id: args.id,
        })
      }
      const skillCheck = await recordSkillCheck(
        ctx.db,
        skillWriter(user, args.skill_id),
        {
          artifactId: args.id,
          versionId: result.versionId,
          withoutSkill: args.without_skill === true,
          runId: source.runId,
        },
      )
      return jsonResult({
        id: args.id,
        share_url: shareUrl(
          ctx.baseUrl,
          args.id,
          summary?.visibility ?? 'private',
        ),
        title: summary?.title ?? null,
        visibility: summary?.visibility ?? null,
        link_expires_at: summary?.linkExpiresAt ?? null,
        visibility_label: summary
          ? scopeLabel(summary.visibility, user.locale)
          : null,
        version_id: result.versionId,
        ...missingImagesField(result.missingImages),
        ...(skillCheck ? { skill_check: skillCheck } : {}),
      })
    },
  )

  server.registerTool(
    'append_artifact',
    {
      title: 'Append to artifact',
      description: toolDescription(
        'Append content exactly as provided to an existing single-file artifact and create a version at the same share link. Version retention may prune older versions. No newline or separator is inserted. Markdown content is added at the end; HTML content is inserted immediately before a closing body tag, or at the end when no closing body tag exists. When an unclosed script or comment in the artifact would hide the content, nothing is appended and the error names it. Static sites are not supported. After a transport error, read the artifact with get_artifact before retrying because the append may already have succeeded.',
      ),
      outputSchema: z.object(UPDATE_OUTPUT_SCHEMA),
      annotations: PUBLIC_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z.object({
        id: ArtifactIdParamsSchema.shape.id.describe(
          'The artifact id from share_artifact or list_artifacts.',
        ),
        content: ArtifactAppendRequestSchema.shape.content.describe(
          'Non-empty content to insert without adding a separator. Markdown places it at the end of the current source. HTML places it immediately before an ASCII case-insensitive </body> closing tag, or at the end when that tag is absent.',
        ),
        ...followedSkillInput(ctx),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const permission = await checkUploadAccess(user)
      if (permission.kind !== 'allowed') return permissionError(permission)
      const wsLimited = await perWorkspaceLimit(ctx, user.workspaceId)
      if (wsLimited) return wsLimited

      const result = await publish({
        actor: mcpActor(ctx, user),
        db: ctx.db,
        target: { kind: 'append', artifactId: args.id },
        content: { kind: 'append', content: args.content },
        waitUntil: (promise) => ctx.executionContext.waitUntil(promise),
      })
      if (result.kind === 'forbidden') return artifactNotFoundError()
      if (result.kind === 'self-upload-disabled') {
        return permissionError(result)
      }
      if (result.kind === 'invalid-append-content') {
        return toolError({
          code: 'storage-failed',
          message: 'Could not save the new version. Try again.',
          recoverable_by: 'agent',
        })
      }
      if (result.kind === 'append-hidden')
        return toolError({
          code: 'append-hidden',
          message: result.message,
          recoverable_by: 'agent',
          hint: 'Read the source with get_artifact, close that part (a common cause is <\\/script> written as the closing tag), and replace the whole document with update_artifact, including the content you wanted to append.',
        })
      if (result.kind === 'version-conflict')
        return toolError({
          code: 'version_conflict',
          message: result.currentVersionId
            ? `The artifact changed before append. Current version: ${result.currentVersionId}.`
            : 'The artifact changed before append.',
          recoverable_by: 'agent',
          hint: 'Retry the same append_artifact call to append to the latest version.',
        })
      if (result.kind === 'copy-forbidden')
        return toolError({
          code: 'copy-forbidden',
          message:
            'Static sites are not supported. Use update_artifact to replace the full source.',
          recoverable_by: 'agent',
        })
      if (result.kind !== 'ok') return versionError(result)

      let summary: Awaited<ReturnType<typeof loadShareableViewAccess>> = null
      try {
        summary = await loadShareableViewAccess(
          ctx.db,
          mcpUserAsSessionUser(user),
          args.id,
        )
      } catch (err) {
        logErrorDiagnostic('mcp_append_summary_failed', err, {
          shareable_id: args.id,
        })
      }
      const skillCheck = await recordSkillCheck(
        ctx.db,
        skillWriter(user, args.skill_id),
        {
          artifactId: args.id,
          versionId: result.versionId,
        },
      )
      return jsonResult({
        id: args.id,
        share_url: shareUrl(
          ctx.baseUrl,
          args.id,
          summary?.visibility ?? 'private',
        ),
        title: summary?.title ?? null,
        visibility: summary?.visibility ?? null,
        link_expires_at: summary?.linkExpiresAt ?? null,
        visibility_label: summary
          ? scopeLabel(summary.visibility, user.locale)
          : null,
        version_id: result.versionId,
        ...missingImagesField(result.missingImages),
        ...(skillCheck ? { skill_check: skillCheck } : {}),
      })
    },
  )

  server.registerTool(
    'list_artifacts',
    {
      title: 'List artifacts',
      description: toolDescription(
        'Use q for full-text search including body text; query matches titles only. Combining query with q, owners or periods returns validation_failed. Search returns grouped representatives, excerpts, group sizes and bounded group totals (eq exact, gte lower bound). Repeat filters with cursor. Rephrase the query and search again before concluding that nothing exists. Without search inputs, list artifacts (id, title, link, visibility, project, updated time), newest first. Without project_id, list only artifacts you own. With project_id, list artifacts visible to you under that project, including owner_email. Filter with project_id (a project id from list_projects, or "" for the unfiled inbox) and/or query (a title search). If has_more is true, pass next_cursor as cursor to retrieve the next page.',
      ),
      outputSchema: z.object(LIST_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z.object({
        q: ArtifactsListQuerySchema.shape.q.describe(
          'Full-text body and title search; empty string browses discoverable files. Do not combine with query.',
        ),
        owner_user_ids: ArtifactsListQuerySchema.shape.owner_user_ids.describe(
          'Owner user IDs, not email addresses.',
        ),
        date_field: ArtifactsListQuerySchema.shape.date_field.describe(
          'Period field: updated activity or last viewed by you. Requires days or from/to.',
        ),
        days: z
          .union([
            z.enum(['7', '30', '90']),
            z.literal(7),
            z.literal(30),
            z.literal(90),
          ])
          .optional()
          .describe(
            'Last 7, 30 or 90 days; requires date_field and excludes from/to.',
          ),
        from: ArtifactsListQuerySchema.shape.from.describe(
          'Inclusive ISO date/time; requires date_field.',
        ),
        to: ArtifactsListQuerySchema.shape.to.describe(
          'Exclusive ISO timestamp or inclusive UTC calendar date; requires date_field.',
        ),
        project_id: ArtifactsListQuerySchema.shape.project_id.describe(
          'Only artifacts in this project (a project id from list_projects), or "" for the unfiled inbox. Omit for all.',
        ),
        query: ArtifactsListQuerySchema.shape.query.describe(
          'Only artifacts whose title contains this text (case-insensitive).',
        ),
        cursor: ArtifactsListQuerySchema.shape.cursor.describe(
          'Cursor returned as next_cursor for the previous page.',
        ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const parsed = ArtifactsListQuerySchema.safeParse({
        ...args,
        days: args.days === undefined ? undefined : String(args.days),
      })
      if (!parsed.success)
        return toolError({
          code: 'validation_failed',
          message: 'Invalid search filters.',
          recoverable_by: 'agent',
          hint: 'Use q for body search or query for titles, not both; check the period.',
        })
      const result = isArtifactsSearch(parsed.data)
        ? await searchCliArtifacts(
            ctx.db,
            workspaceSearchIndexes(),
            mcpUserAsSessionUser(user),
            {
              ...parsed.data,
              baseUrl: ctx.baseUrl,
              source: 'mcp',
            },
          )
        : await listCliArtifacts(ctx.db, mcpUserAsSessionUser(user), {
            baseUrl: ctx.baseUrl,
            projectId: args.project_id,
            query: args.query,
            cursor: args.cursor,
          })
      if (result.kind === 'daily-limit')
        return toolError({
          ...result.limit.error,
          retry_after_seconds: result.limit.retry_after_seconds,
          recoverable_by: 'agent',
          hint: 'Wait until retry_at before searching again.',
        })
      if (result.kind === 'capacity-exceeded')
        return toolError({
          code: 'search_capacity_exceeded',
          message: 'Search capacity exceeded.',
          recoverable_by: 'agent',
          hint: 'Narrow the query or filters and search again.',
        })
      if (result.kind === 'invalid-input')
        return toolError({
          code: 'validation_failed',
          message: 'Invalid search filters.',
          recoverable_by: 'agent',
          hint: 'Check the search period and retry.',
        })
      if (result.kind === 'invalid-project') {
        return toolError({
          code: 'not-found',
          message: 'No project with that id is available to you.',
          recoverable_by: 'agent',
          hint: 'Call list_projects for the project ids you can use.',
        })
      }
      if (result.kind === 'invalid-cursor') {
        return toolError({
          code: 'validation_failed',
          message:
            'The cursor is invalid or does not match the requested filters.',
          recoverable_by: 'agent',
          hint: 'Restart listing without cursor and use the returned next_cursor unchanged.',
        })
      }
      return jsonResult({
        ...result.data,
        artifacts: result.data.artifacts.map((artifact) => ({
          ...artifact,
          visibility_label: scopeLabel(artifact.visibility, user.locale),
        })),
      })
    },
  )

  server.registerTool(
    'get_artifact',
    {
      title: 'Get artifact',
      description: toolDescription(
        'Read back the Markdown or HTML source of an artifact you can view — your own, or one shared with you in your workspace. The response returns the source in content and the version actually read in version_id. Pass version_id to read an earlier published single-file version, including a comment anchor.version_id. Repeat that version_id on continuation calls. Pass include to also return the version history ("versions") of your own artifacts in the same call. To read comment threads, call list_comments. If you do not know the id, call list_artifacts first. If the response sets truncated:true, the source is larger than one read returns: call get_artifact again with offset set to the returned next_offset and concatenate the content parts, until truncated is false. Multi-file sites cannot be read this way.',
      ),
      outputSchema: z.object(GET_ARTIFACT_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z.object({
        id: ArtifactIdParamsSchema.shape.id.describe(
          'The artifact id from list_artifacts or share_artifact.',
        ),
        version_id: ArtifactReadQuerySchema.shape.version_id.describe(
          'Published version id to read. Omit for current source.',
        ),
        offset: ArtifactReadQuerySchema.shape.offset.describe(
          'Character offset to start reading the source from. Omit to read from the start. When a read returns truncated:true, call again with offset set to the returned next_offset to continue.',
        ),
        include: ArtifactIncludeSchema.extract(['versions'])
          .array()
          .optional()
          .describe(
            'Extra data to return alongside the source: "versions" for the version history (your own artifacts only). Omit for source only.',
          ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()

      const sessionUser = mcpUserAsSessionUser(user)
      const result = await getArtifactReadback(ctx.db, sessionUser, {
        id: args.id,
        baseUrl: ctx.baseUrl,
        version_id: args.version_id,
        offset: args.offset,
        include: args.include,
      })
      switch (result.kind) {
        case 'ok':
          return jsonResult(result.data)
        case 'not-found':
          return artifactNotViewableError()
        case 'unsupported-kind':
          return unreadableKindError(result.artifactKind)
        case 'version-removed':
          return toolError({
            code: 'version-removed',
            message: 'This version was removed by retention.',
            hint: 'Omit version_id to inspect current content.',
            recoverable_by: 'agent',
          })
        case 'source-unavailable':
          return sourceUnavailableError()
        default: {
          return assertNever(result)
        }
      }
    },
  )

  server.registerTool(
    'preview_artifact',
    {
      title: 'Preview artifact',
      description: toolDescription(
        'Show a compact card for an artifact you can view — your own, or one shared with you in your workspace — with an action to open the full artifact in Artifact Share. Use it when the user wants to inspect or open a shared artifact. If you do not know the id, call list_artifacts first.',
      ),
      outputSchema: z.object(PREVIEW_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
      // Link the tool to its UI widget. ChatGPT reads the "openai/outputTemplate"
      // alias; Claude and the MCP Apps standard read "_meta.ui.resourceUri".
      // Setting both makes one tool render in either host.
      _meta: {
        ui: { resourceUri: ARTIFACT_PREVIEW_TEMPLATE_URI },
        'openai/outputTemplate': ARTIFACT_PREVIEW_TEMPLATE_URI,
        'openai/toolInvocation/invoking': 'Opening preview…',
        'openai/toolInvocation/invoked': 'Preview ready.',
      },
      inputSchema: z.object({
        id: ArtifactIdParamsSchema.shape.id.describe(
          'The artifact id from list_artifacts or share_artifact.',
        ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()

      const sessionUser = mcpUserAsSessionUser(user)
      const access = await loadCommentAccess(ctx.db, sessionUser, args.id)
      if (!access) return artifactNotViewableError()

      let title: string | null = null
      if (access.isOwner) {
        try {
          const summary = await getOwnedShareableSummary(ctx.db, user, args.id)
          title = summary?.title ?? null
        } catch (err) {
          logErrorDiagnostic('mcp_preview_title_failed', err, {
            shareable_id: args.id,
          })
        }
      }

      const shareLink = shareUrl(ctx.baseUrl, args.id, access.visibility)
      const locale = isSupportedLocale(user.locale)
        ? user.locale
        : DEFAULT_LOCALE
      return {
        content: textContent({
          id: args.id,
          share_url: shareLink,
          title,
          locale,
        }),
        structuredContent: {
          id: args.id,
          share_url: shareLink,
          title,
          artifact_kind: access.artifactKind,
          locale,
        },
      }
    },
  )

  registerCommentTools(server, ctx, getUser, commentMutationOptions)

  registerProjectTools(server, ctx, getUser)
  if (ctx.skillsEnabled) registerSkillTools(server, ctx, getUser)

  server.registerTool(
    'edit_artifact',
    {
      title: 'Edit artifact settings',
      description: toolDescription(
        'Change an artifact\'s settings in one call: rename it, change who can view it, set or clear a link expiry, add or remove specific viewers, and file it under a project or back to the unfiled inbox. Pass only the fields you want to change; omitted fields are left as-is. The share link and version history stay the same — use update_artifact instead to replace the content. visibility "workspace" = everyone in the company, "project" = members of the artifact\'s project, "private" = only the people you share with, and "link" = anyone with the URL. On a colleague\'s file, a manager of its project or a workspace admin can switch between "project" and "workspace" by passing visibility alone; only the owner can make any other change to who can view it. For an existing link, omitted link_expires_at preserves its current expiry; null requests unlimited expiry when allowed. To change the location, set project_id to a project id (from list_projects), or to "" (empty string) to return it to the unfiled inbox; omit project_id to leave the location unchanged. Moving a "private" artifact into a project that only its members can view, with no members outside your organization, also shares it with those members (visibility becomes "project"); pass visibility "private" in the same call to keep it private. Moving a "project" artifact makes it follow the new project, so who can view it can change; only its owner, a manager of its current project, or a workspace admin can make such a move. An artifact with any other visibility keeps its viewers when it moves. After a move into a project, audience reports whether the visibility changed and, when it stayed private, how to share it with the project.',
      ),
      outputSchema: z.object(EDIT_OUTPUT_SCHEMA),
      annotations: PUBLIC_IDEMPOTENT_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z.object({
        id: ArtifactIdParamsSchema.shape.id.describe(
          'The artifact id from list_artifacts or share_artifact.',
        ),
        title: CliEditRequestSchema.shape.title.describe(
          'New display title. Pass an empty string to clear it and fall back to the title in the content.',
        ),
        visibility: VisibilitySchema.extract([
          'workspace',
          'project',
          'private',
          'link',
        ])
          .optional()
          .describe(
            'Who can view it. "workspace" = everyone in the company; "project" = members of the project, following its sharing scope (the artifact must be in a project or moved into one with project_id); "private" = only the people shared with; "link" = anyone with the URL.',
          ),
        link_expires_at: CliEditRequestSchema.shape.link_expires_at.describe(
          'For link visibility, a future RFC3339 UTC timestamp sets a finite expiry, null means unlimited expiry. Omit to preserve an existing link expiry or use the workspace default when changing a non-link artifact to link.',
        ),
        add_emails: CliEditRequestSchema.shape.add_emails.describe(
          'Email addresses to grant view access to.',
        ),
        remove_emails: CliEditRequestSchema.shape.remove_emails.describe(
          'Email addresses to revoke view access from.',
        ),
        project_id: z
          .string()
          .optional()
          .describe(
            'Move the artifact: a project id (from list_projects) files it under that project; "" (empty string) returns it to the unfiled inbox. Omit to leave its location unchanged.',
          ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()

      const edited = await editShareableSettings(
        ctx.db,
        user,
        args.id,
        payloadFromMcpEditArgs(args),
      )
      if (edited.kind === 'not-found') return artifactNotFoundError()
      if (edited.kind === 'invalid-destination')
        return invalidDestinationError()
      if (edited.kind !== 'ok') return editShareError(edited)

      const state = edited.shareable
      return jsonResult({
        id: args.id,
        share_url:
          state.artifactKind === 'skill'
            ? skillPageUrl(ctx.baseUrl, args.id)
            : shareUrl(ctx.baseUrl, args.id, state.visibility),
        title: state.title,
        visibility: state.visibility,
        link_expires_at: state.linkExpiresAt,
        visibility_label: scopeLabel(state.visibility, user.locale),
        project_id: state.projectId,
        ...(edited.audience
          ? {
              audience: wireMoveAudience(
                edited.audience,
                'call edit_artifact with visibility "project".',
              ),
            }
          : {}),
      })
    },
  )

  server.registerTool(
    'delete_artifact',
    {
      title: 'Delete artifact',
      description: toolDescription(
        'Permanently delete an artifact you published, including its entire version history. This cannot be undone and the share link stops working. Only the owner can delete it. To stop sharing without deleting, use edit_artifact to set visibility to "private" instead.',
      ),
      outputSchema: z.object(DELETE_OUTPUT_SCHEMA),
      annotations: PUBLIC_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z.object({
        id: ArtifactIdParamsSchema.shape.id.describe(
          'The artifact id from list_artifacts or share_artifact.',
        ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()

      const result = await deleteShareable(
        ctx.db,
        {
          id: user.id,
          workspaceId: user.workspaceId,
          emailVerified: user.emailVerified,
        },
        args.id,
      )
      if (result.kind === 'not-found') return artifactNotFoundError()
      if (result.kind === 'delete-failed') {
        return toolError({
          code: 'delete-failed',
          message: 'Could not delete the artifact. Try again.',
          recoverable_by: 'agent',
        })
      }
      return jsonResult(deleteArtifactSuccessBody(args.id))
    },
  )
}

function artifactNotFoundError(): ToolTextResult {
  return toolError({
    code: 'not-found',
    message: 'No artifact with that id is owned by you.',
    recoverable_by: 'agent',
    hint: 'Call list_artifacts to find the right id.',
  })
}

function projectVisibilityWithoutProjectError(): ToolTextResult {
  return toolError({
    code: 'invalid-visibility',
    message: 'Project visibility requires project_id.',
    recoverable_by: 'agent',
    hint: 'Pass a project_id from list_projects, or choose another visibility.',
  })
}

function invalidDestinationError(): ToolTextResult {
  return toolError({
    code: 'invalid-destination',
    message: 'project_id does not match a project in your workspace.',
    recoverable_by: 'agent',
    hint: 'Pass a project_id from list_projects, or omit it to use the unfiled inbox.',
  })
}

export function editShareError(
  result: Exclude<
    EditShareableSettingsResult,
    { kind: 'ok' | 'invalid-destination' }
  >,
): ToolTextResult {
  switch (result.kind) {
    case 'invalid-visibility':
      return toolError({
        code: 'invalid-visibility',
        message: 'Project visibility requires the artifact to be in a project.',
        recoverable_by: 'agent',
        hint: 'Move the artifact to a project before selecting project visibility.',
      })
    case 'skill-link-unavailable':
      return toolError({
        code: 'skill-link-unavailable',
        message: 'A skill cannot be shared by link.',
        recoverable_by: 'agent',
        hint: 'Choose visibility "private", "project", or "workspace", or pass grant_emails to share it with people by name.',
      })
    case 'not-found':
      return artifactNotFoundError()
    case 'bot-artifact-grant-unsupported':
      return toolError({
        code: 'bot-artifact-grant-unsupported',
        message: 'Bots cannot receive artifact-level grants.',
        recoverable_by: 'agent',
        hint: "Share the bot's project audience instead of the single artifact.",
      })
    case 'audience-change-not-allowed':
      return toolError({
        code: 'forbidden',
        message: AUDIENCE_CHANGE_NOT_ALLOWED,
        recoverable_by: 'human',
      })
    case 'bot-home-unavailable':
      return toolError({
        code: 'bot-home-unavailable',
        message: 'Bot-owned artifacts have no home destination.',
        recoverable_by: 'agent',
        hint: 'Move the artifact to a project instead.',
      })
    case 'workspace-unavailable':
      return toolError({
        code: 'workspace-scope-unavailable',
        message:
          'This is a personal Google account, so it cannot share with a whole company.',
        recoverable_by: 'agent',
        hint: 'Set visibility to "private" and pass viewers as add_emails instead.',
      })
    case 'link-sharing-disabled':
      return toolError({
        ...LINK_SHARING_DISABLED,
        recoverable_by: 'human',
      })
    case 'link-publish-rate-limited':
      return toolError({
        code: 'link-publish-rate-limited',
        message: `This new workspace has reached its daily limit of ${result.limit} new link shares; share with specific people now and retry the link in ${Math.ceil(result.retryAfterSeconds / 3600)} hours.`,
        recoverable_by: 'agent',
        hint: 'Do not retry now: keep the file with specific people and set link visibility again after the window passes.',
      })
    case 'link-expiry-invalid':
      return toolError({
        code: 'link-expiry-invalid',
        message: 'The link expiry is invalid for this workspace policy.',
        recoverable_by: 'agent',
        hint: 'Pass a future RFC3339 UTC timestamp within the workspace maximum, or null only when unlimited expiry is allowed.',
      })
    case 'too-many-grants':
      return toolError({
        code: 'too-many-grants',
        message: `Share with at most ${result.limit} email addresses.`,
        recoverable_by: 'agent',
      })
    case 'commit-failed':
      return toolError({
        code: 'edit-failed',
        message: 'Could not save the changes. Try again.',
        recoverable_by: 'agent',
      })
  }
}

function unreadableKindError(artifactKind: string): ToolTextResult {
  return toolError({
    code: 'unsupported-kind',
    message:
      artifactKind === 'pdf'
        ? 'This artifact is a PDF, so it has no text source to read. Open the share link to view it, or download the original file with the Artifact Share CLI.'
        : artifactKind === 'video'
          ? 'This artifact is a video, so it has no text source to read. Open the share link to watch it, or download the original file with the Artifact Share CLI.'
          : `This artifact is a ${artifactKind}, a multi-file site, so its source cannot be read as a single text. Open the share link to view it.`,
    recoverable_by: 'human',
  })
}

function sourceUnavailableError(): ToolTextResult {
  return toolError({
    code: 'source-unavailable',
    message: 'The artifact source is not available right now. Try again.',
    recoverable_by: 'agent',
  })
}

async function uploadError(
  ctx: McpRequestContext,
  user: McpUser,
  result: Exclude<UploadShareableResult, { kind: 'ok' }>,
  containerId: string | null,
): Promise<ToolTextResult> {
  switch (result.kind) {
    case 'unsupported-type':
      return toolError({
        code: 'unsupported-type',
        message: 'Only HTML and Markdown can be shared.',
        recoverable_by: 'agent',
        hint: 'Pass HTML or Markdown content (set format to "html" or "markdown").',
      })
    case 'invalid-image':
      return toolError({
        code: result.code,
        message: result.message,
        recoverable_by: 'agent',
      })
    case 'too-large':
      return toolError({
        code: 'too-large',
        message: 'The artifact is larger than 25 MB.',
        recoverable_by: 'agent',
        hint: `Reduce embedded images or split the content, or share large or multi-file artifacts from an AI agent with: npx --yes @artifactshare/cli share <path>. Setup guide: ${CONNECT_AI_AGENTS_URL}`,
      })
    case 'invalid-path':
      return toolError({
        code: 'invalid-path',
        message: 'The content could not be packaged for sharing. Try again.',
        recoverable_by: 'agent',
      })
    case 'workspace-unavailable':
      return toolError({
        code: 'workspace-scope-unavailable',
        message:
          'This is a personal Google account, so it cannot share with a whole company.',
        recoverable_by: 'agent',
        hint: 'Ask who should see it and pass their emails as grant_emails instead of visibility "workspace".',
      })
    case 'bot-artifact-grant-unsupported':
      return toolError({
        code: 'bot-artifact-grant-unsupported',
        message:
          'Artifact-level grants to bot email addresses are not supported.',
        recoverable_by: 'agent',
        hint: "Remove the bot email from grant_emails and share the bot's project audience instead of the single artifact.",
      })
    case 'link-sharing-disabled':
      return toolError({
        ...LINK_SHARING_DISABLED,
        recoverable_by: 'human',
      })
    case 'link-publish-rate-limited':
      return toolError({
        code: 'link-publish-rate-limited',
        message: `This new workspace has reached its daily limit of ${result.limit} new link shares; share with specific people now and retry the link in ${Math.ceil(result.retryAfterSeconds / 3600)} hours.`,
        recoverable_by: 'agent',
        hint: 'Do not retry now: keep the file with specific people and set link visibility again after the window passes.',
      })
    case 'link-expiry-invalid':
      return toolError({
        code: 'link-expiry-invalid',
        message: 'The link expiry is invalid for this workspace policy.',
        recoverable_by: 'agent',
        hint: 'Pass a future RFC3339 UTC timestamp within the workspace maximum, or null only when unlimited expiry is allowed.',
      })
    case 'too-many-grants':
      return toolError({
        code: 'too-many-grants',
        message: `Share with at most ${result.limit} email addresses.`,
        recoverable_by: 'agent',
      })
    case 'workspace-access-revoked':
      return toolError({
        code: 'workspace-access-revoked',
        message: 'Your access to this workspace has been revoked.',
        recoverable_by: 'human',
        hint: 'Ask a workspace admin to restore your workspace membership.',
      })
    case 'contributor-limit-exceeded':
      return toolError({
        code: 'contributor-limit',
        message:
          'This workspace cannot add more contributors. Contact the Artifact Share team.',
        recoverable_by: 'human',
        hint: 'Contact the Artifact Share team for help.',
      })
    case 'quota-exceeded':
      const destination = containerId
        ? await ctx.db
            .selectFrom('artifact_containers')
            .innerJoin(
              'workspaces',
              'workspaces.id',
              'artifact_containers.workspace_id',
            )
            .select([
              'artifact_containers.workspace_id as workspace_id',
              'workspaces.plan as plan',
            ])
            .where('artifact_containers.id', '=', containerId)
            .executeTakeFirst()
        : { workspace_id: user.workspaceId, plan: user.plan }
      const billingWorkspaceId = destination?.workspace_id
      const upgradeRequest =
        billingWorkspaceId && destination?.plan === 'free'
          ? await buildUpgradeRequest({
              db: ctx.db,
              actor: user,
              billingWorkspaceId,
              limitType: 'storage',
              observedPlan: 'free',
              locale: isSupportedLocale(user.locale)
                ? user.locale
                : DEFAULT_LOCALE,
              appBaseUrl: ctx.baseUrl,
            })
          : null
      return toolError({
        code: 'quota-exceeded',
        message: 'The workspace is out of storage.',
        recoverable_by: 'human',
        hint: 'Ask a workspace admin to free space or raise the plan.',
        ...(upgradeRequest && { upgrade_request: upgradeRequest }),
      })
    case 'invalid-container':
      return invalidDestinationError()
    case 'key-conflict':
      return toolError({
        code: 'storage-failed',
        message: 'Could not save the artifact. Try again.',
        recoverable_by: 'agent',
      })
    case 'storage-failed':
      return toolError({
        code: 'storage-failed',
        message: 'Could not save the artifact. Try again.',
        recoverable_by: 'agent',
      })
    case 'id-exhausted':
      return toolError({
        code: 'id-exhausted',
        message: 'Could not allocate a share link. Try again.',
        recoverable_by: 'agent',
      })
  }
  return toolError({
    code: 'storage-failed',
    message: 'Could not save the new version. Try again.',
    recoverable_by: 'agent',
  })
}

function versionError(
  result: Exclude<CreateVersionResult, { kind: 'ok' }>,
): ToolTextResult {
  switch (result.kind) {
    case 'not-found':
      return artifactNotFoundError()
    case 'version-conflict':
      return toolError({
        code: 'version_conflict',
        message: 'The artifact changed before the update was committed.',
        recoverable_by: 'agent',
        hint: 'Read the latest artifact, reapply the change, and try again.',
      })
    case 'copy-forbidden':
      return toolError({
        code: 'update-unsupported',
        message:
          'This artifact is a multi-file site and cannot be updated this way.',
        recoverable_by: 'human',
      })
    case 'invalid-image':
      return toolError({
        code: result.code,
        message: result.message,
        recoverable_by: 'agent',
      })
    case 'too-large':
      return toolError({
        code: 'too-large',
        message: 'The new version is larger than 25 MB.',
        recoverable_by: 'agent',
        hint: `Reduce embedded images or split the content, or update large or multi-file artifacts from an AI agent with: npx --yes @artifactshare/cli update <share-url> <path>. Setup guide: ${CONNECT_AI_AGENTS_URL}`,
      })
    case 'unsupported-type':
      return toolError({
        code: 'unsupported-type',
        message: 'Only HTML and Markdown can be shared.',
        recoverable_by: 'agent',
      })
    case 'invalid-path':
      return toolError({
        code: 'invalid-path',
        message: 'The content could not be packaged. Try again.',
        recoverable_by: 'agent',
      })
    case 'workspace-access-revoked':
      return toolError({
        code: 'workspace-access-revoked',
        message: 'Your access to this workspace has been revoked.',
        recoverable_by: 'human',
        hint: 'Ask a workspace admin to restore your workspace membership.',
      })
    case 'quota-exceeded':
      return toolError({
        code: 'quota-exceeded',
        message: 'The workspace is out of storage.',
        recoverable_by: 'human',
      })
    case 'invalid-container':
      return invalidDestinationError()
    case 'storage-failed':
      return toolError({
        code: 'storage-failed',
        message: 'Could not save the new version. Try again.',
        recoverable_by: 'agent',
      })
  }
  return toolError({
    code: 'storage-failed',
    message: 'Could not save the new version. Try again.',
    recoverable_by: 'agent',
  })
}

export function publishContentHash(args: {
  format: Format
  visibility: Visibility
  grantEmails: string[]
  title: string | undefined
  content: string
  containerId: string | null
  linkExpiresAt?: string | null
}): Promise<string> {
  const canonical = JSON.stringify([
    args.format,
    args.visibility,
    args.grantEmails.toSorted(),
    args.title ?? '',
    args.content,
    args.containerId ?? '',
    args.linkExpiresAt === undefined
      ? '<workspace-default>'
      : args.linkExpiresAt === null
        ? '<unlimited>'
        : args.linkExpiresAt,
  ])
  return computeTextSha256(canonical)
}

function skillWriter(user: McpUser, followed?: string): SkillWriter {
  return {
    user: mcpUserAsSessionUser(user),
    surface: 'mcp',
    agent: null,
    followed,
  }
}

function mcpActor(ctx: McpRequestContext, user: McpUser): Actor {
  const actor = actorFrom(user, null, {
    via: 'mcp',
    client: {
      kind: ctx.identity.mode === 'dev' ? 'development' : 'oauth_client',
      id: ctx.identity.clientId,
    },
  })
  if (!actor) {
    throw new TypeError('MCP publish identity must resolve to a human actor.')
  }
  return actor
}

async function existingArtifactResult(
  ctx: McpRequestContext,
  user: McpUser,
  shareableId: string,
  fallbackVisibility: Visibility,
): Promise<ToolTextResult> {
  let summary: OwnedShareableSummary | null = null
  try {
    summary = await getOwnedShareableSummary(ctx.db, user, shareableId)
  } catch (err) {
    logErrorDiagnostic('mcp_idempotency_summary_failed', err, {
      shareable_id: shareableId,
    })
  }
  const visibility = summary?.visibility ?? fallbackVisibility
  return jsonResult({
    id: shareableId,
    share_url: shareUrl(ctx.baseUrl, shareableId, visibility),
    title: summary?.title ?? null,
    visibility,
    link_expires_at: summary?.linkExpiresAt ?? null,
    visibility_label: scopeLabel(visibility, user.locale),
  })
}

async function artifactSource(
  user: McpUser,
  args: { content?: string | undefined; output_ref?: string | undefined },
): Promise<
  | {
      kind: 'ok'
      content: string
      format: Format | undefined
      runId: string | undefined
    }
  | { kind: 'error'; error: ToolTextResult }
> {
  const invalid = (message: string, hint: string) =>
    ({
      kind: 'error',
      error: toolError({
        code: 'invalid-input',
        message,
        recoverable_by: 'agent',
        hint,
      }),
    }) as const
  if (args.output_ref === undefined) {
    if (args.content === undefined)
      return invalid(
        'Pass the document as content, or an output_ref from run_skill_script.',
        'Pass content with the full source.',
      )
    return {
      kind: 'ok',
      content: args.content,
      format: undefined,
      runId: undefined,
    }
  }
  if (args.content !== undefined)
    return invalid(
      'Pass content or output_ref, not both.',
      'Drop content to share the run output, or drop output_ref.',
    )
  const read = await readSkillRunOutput(
    env.BUCKET,
    args.output_ref,
    user.id,
    Date.now(),
  )
  if (read.kind !== 'ok')
    return {
      kind: 'error',
      error: toolError({
        code:
          read.kind === 'expired'
            ? 'output-ref-expired'
            : 'output-ref-not-found',
        message:
          read.kind === 'expired'
            ? 'That run output is more than 24 hours old and is gone.'
            : 'No run output with that output_ref is available to you. An output_ref works only for the user who ran the script.',
        recoverable_by: 'agent',
        hint: 'Run the script again with run_skill_script and pass the new output_ref.',
      }),
    }
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)
  } catch {
    return invalid(
      `${read.name} is not text, so it cannot be shared as HTML or Markdown.`,
      'Share an HTML or Markdown output instead.',
    )
  }
  if (content.length === 0)
    return invalid(
      `${read.name} is empty.`,
      'Share an output that has content.',
    )
  return {
    kind: 'ok',
    content,
    format: formatOfName(read.name),
    runId: read.runId,
  }
}

function formatOfName(name: string): Format | undefined {
  if (/\.html?$/iu.test(name)) return 'html'
  if (/\.(?:md|markdown)$/iu.test(name)) return 'markdown'
  return undefined
}

export function buildArtifactFile(content: string, format: Format): File {
  const ext = format === 'html' ? 'html' : 'md'
  const type =
    format === 'html'
      ? 'text/html; charset=utf-8'
      : 'text/markdown; charset=utf-8'
  return new File([content], `artifact.${ext}`, { type })
}

const FORMAT_SNIFF_WINDOW = 4096

export function inferFormat(content: string, explicit?: Format): Format {
  if (explicit) return explicit
  const head = content.trimStart().slice(0, FORMAT_SNIFF_WINDOW).toLowerCase()
  if (
    /^<!doctype html/.test(head) ||
    /<(?:html|head|body|script|style)\b/.test(head)
  ) {
    return 'html'
  }
  return 'markdown'
}
