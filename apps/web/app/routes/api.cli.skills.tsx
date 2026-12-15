import {
  SkillListResponseSchema,
  SkillPublishFormSchema,
  SkillPublishResponseSchema,
} from '@artifactshare/contract'
import {
  MaxFilesExceededError,
  parseFormData,
} from '@remix-run/form-data-parser'
import {
  MaxFileSizeExceededError,
  MaxTotalSizeExceededError,
} from '@remix-run/multipart-parser'
import { env } from 'cloudflare:workers'
import {
  errorResponse,
  keyConflictResponse,
  refusalResponse,
  selfUploadDisabledResponse,
} from '~/lib/api-errors'
import { assertNever } from '~/lib/assert-never'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { devAppPort, isProduction, shareableUrl } from '~/lib/hosts'
import { SKILL_UPLOAD_LIMITS } from '~/lib/product-contracts'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { ctxContext, getCliAuthority, requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { skillCatalog } from '~/services/skill/skill-catalog.server'
import { skillListBody } from '~/services/skill/skill-catalog-responses.server'
import { publishSkill } from '~/services/skill/skill-publish.server'
import {
  publishSkillFromSource,
  sourceProblemText,
  stopFollowingSource,
  type PublishFromSourceResult,
} from '~/services/skill/skill-source.server'
import {
  skillsDisabledResponse,
  skillWriteForbiddenResponse,
} from '~/services/skill/skill-responses.server'
import {
  staticSiteBundleResponse,
  staticSiteParseErrorResponse,
} from '~/services/static-site/static-site-upload-response.server'
import type { Route } from './+types/api.cli.skills'

export const middleware = [requireUserApiWithBearerMiddleware]

const SKILL_MULTIPART_LIMITS = {
  maxFiles: SKILL_UPLOAD_LIMITS.files,
  maxFileSize: SKILL_UPLOAD_LIMITS.totalBytes,
  maxParts: SKILL_UPLOAD_LIMITS.files + 4,
  maxTotalSize: SKILL_UPLOAD_LIMITS.totalBytes,
}
const SKILL_MB = SKILL_UPLOAD_LIMITS.totalBytes / (1024 * 1024)

function tooManySkillFiles() {
  return errorResponse(
    'too-many-files',
    `A skill can include at most ${SKILL_UPLOAD_LIMITS.files} files.`,
    400,
  )
}

function skillTooLarge() {
  return errorResponse(
    'too-large',
    `A skill can be at most ${SKILL_MB} MB in all.`,
    413,
  )
}

export async function loader({ context, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const catalog = await skillCatalog(createDb(), {
    user,
    agent: cliAgentAuthority(getCliAuthority(context)),
  })
  return Response.json(
    SkillListResponseSchema.parse(skillListBody(catalog, url.origin)),
  )
}

export async function action({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const authority = getCliAuthority(context)
  const agent = cliAgentAuthority(authority)
  if (authority !== null && authority.kind !== 'unrestricted' && !agent)
    return cliScopeDeniedResponse()

  let form: FormData
  try {
    form = await parseFormData(request, SKILL_MULTIPART_LIMITS)
  } catch (error) {
    if (error instanceof MaxFilesExceededError) return tooManySkillFiles()
    if (
      error instanceof MaxFileSizeExceededError ||
      error instanceof MaxTotalSizeExceededError
    )
      return skillTooLarge()
    const response = staticSiteParseErrorResponse(error)
    if (response) return response
    throw error
  }
  const fields = SkillPublishFormSchema.safeParse({
    container_id: form.get('container_id') ?? undefined,
    skill_id: form.get('skill_id') ?? undefined,
    source: form.get('source') ?? undefined,
    follow: form.get('follow') ?? undefined,
  })
  if (!fields.success)
    return errorResponse('invalid-form-data', 'Invalid upload form data.', 400)
  const files = form.getAll('file').filter((value) => value instanceof File)
  if (fields.data.source !== undefined && files.length > 0)
    return errorResponse(
      'invalid-form-data',
      'Send a source or files, not both.',
      400,
    )
  if (fields.data.follow !== undefined && fields.data.source === undefined)
    return errorResponse(
      'invalid-form-data',
      'follow applies only to a skill published from a source.',
      400,
    )

  if (
    agent &&
    (fields.data.source !== undefined ||
      (fields.data.container_id === undefined &&
        fields.data.skill_id === undefined))
  )
    return cliScopeDeniedResponse()

  const db = createDb()
  const ctx = context.get(ctxContext)
  const target = {
    containerId: fields.data.container_id ?? null,
    skillId: fields.data.skill_id ?? null,
    waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
  }
  if (fields.data.source !== undefined)
    return skillPublishResponse(
      request,
      await publishSkillFromSource(db, user, {
        ...target,
        source: fields.data.source,
        follow:
          fields.data.follow === undefined
            ? null
            : fields.data.follow === 'follow',
      }),
      false,
    )
  const result = await publishSkill(db, user, {
    ...target,
    files,
    agent,
    source: target.skillId === null ? 'folder' : 'to',
  })
  const stoppedFollowing =
    result.kind === 'ok' && result.changed
      ? await stopFollowingSource(db, result.id)
      : false
  return skillPublishResponse(
    request,
    result.kind === 'ok' ? { ...result, source: null } : result,
    stoppedFollowing,
  )
}

function skillPublishResponse(
  request: Request,
  result: PublishFromSourceResult,
  stoppedFollowing: boolean,
): Response {
  switch (result.kind) {
    case 'invalid-source':
    case 'ref-not-found':
    case 'folder-not-found':
    case 'folder-too-large':
      return errorResponse(
        'skill-source-invalid',
        sourceProblemText(result),
        400,
      )
    case 'repository-unavailable':
      return errorResponse(
        'skill-source-unavailable',
        sourceProblemText(result),
        422,
      )
    case 'github-unreachable':
      return errorResponse(
        'skill-source-unavailable',
        sourceProblemText(result),
        503,
      )
    case 'ok':
      return Response.json(
        SkillPublishResponseSchema.parse({
          id: result.id,
          name: result.name,
          url: shareableUrl(
            new URL(request.url).origin,
            result.id,
            result.visibility,
            isProduction(env),
            devAppPort(env),
          ),
          version_id: result.versionId,
          version_number: result.number,
          folder_sha256: result.folderSha256,
          visibility: result.visibility,
          created: result.created,
          changed: result.changed,
          source: result.source,
          stopped_following: stoppedFollowing,
        }),
      )
    case 'invalid-skill':
      return errorResponse(
        'invalid-skill',
        `${result.path}: ${result.problem}`,
        400,
        { details: { path: result.path, problem: result.problem } },
      )
    case 'self-upload-disabled':
      return selfUploadDisabledResponse()
    case 'missing-file':
      return errorResponse('missing-file', 'The skill folder is empty.', 400)
    case 'not-a-skill':
      return errorResponse(
        'copy-forbidden',
        'The target artifact is not a skill.',
        403,
      )
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'skill-write-forbidden':
      return skillWriteForbiddenResponse(result)
    case 'key-target-moved':
      return errorResponse(
        'key-target-moved',
        'The skill with this name moved to another destination.',
        409,
      )
    case 'key-kind-mismatch':
      return errorResponse(
        'key-kind-mismatch',
        'An artifact that is not a skill already uses this name as its key.',
        409,
      )
    case 'key-conflict':
      return keyConflictResponse()
    case 'too-many-files':
      return tooManySkillFiles()
    case 'too-large':
      return skillTooLarge()
    case 'validation-failed':
    case 'file-too-large':
    case 'missing-entrypoint':
    case 'invalid-path':
    case 'path-too-long':
    case 'path-too-deep':
    case 'duplicate-path':
    case 'unsupported-type':
    case 'quota-exceeded':
    case 'version-conflict':
    case 'workspace-access-revoked':
    case 'contributor-limit-exceeded':
    case 'storage-failed':
    case 'workspace-missing':
    case 'workspace-unavailable':
    case 'invalid-container':
    case 'too-many-grants':
    case 'bot-artifact-grant-unsupported':
    case 'id-exhausted':
    case 'link-sharing-disabled':
    case 'link-publish-rate-limited':
    case 'link-expiry-invalid':
      return staticSiteBundleResponse(request, result)
    default:
      return assertNever(result)
  }
}
