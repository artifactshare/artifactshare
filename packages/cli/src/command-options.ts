import { z } from 'zod'
import {
  ARTIFACT_KEY_MAX_LENGTH,
  ArtifactsListQuerySchema,
  VisibilitySchema,
  type CliEditRequest,
  type CliMoveRequest,
  type ProjectEditRequest,
} from '@artifactshare/contract'
import { validationError } from './errors.js'
import { arrayOption } from './shared.js'
import type { ArtifactVisibility, CliError, CliOptions } from './types.js'

type OptionFault = { message: string; hint: string; code?: string }

type OptionRuleResult = OptionFault | null

function faultParams(fault: OptionFault): Record<string, string> {
  return fault.code === undefined
    ? { hint: fault.hint }
    : { hint: fault.hint, code: fault.code }
}

function demand<T>(
  fault: OptionFault,
  accept: (value: unknown) => boolean,
): z.ZodType<T> {
  return z.custom<T>(accept, {
    error: fault.message,
    params: faultParams(fault),
  })
}

function ruled<T extends z.ZodType>(
  schema: T,
  ...rules: ((value: z.infer<T>) => OptionRuleResult)[]
): T {
  return schema.check((ctx) => {
    for (const rule of rules) {
      const fault = rule(ctx.value as z.infer<T>)
      if (!fault) continue
      ctx.issues.push({
        code: 'custom',
        input: ctx.value,
        message: fault.message,
        params: faultParams(fault),
      })
      return
    }
  }) as T
}

export function parseCommandOptions<T extends z.ZodType>(
  schema: T,
  options: CliOptions,
): { value: z.infer<T>; error?: never } | { error: CliError; value?: never } {
  const parsed = schema.safeParse(options)
  if (parsed.success) return { value: parsed.data }
  const issue: { message: string; params?: unknown } | undefined =
    parsed.error.issues[0]
  const fault = issue?.params as OptionFault | undefined
  return {
    error: validationError(
      issue?.message ?? 'The command options are not valid.',
      typeof fault?.hint === 'string' ? fault.hint : '',
      typeof fault?.code === 'string' ? fault.code : undefined,
    ),
  }
}

const text = z.string().optional()
const flag = z.boolean().optional()
const textList = z.union([z.string(), z.array(z.string())]).optional()

function blank(value: string | undefined): boolean {
  return value !== undefined && value.trim() === ''
}

export const ARTIFACTS_VERSIONS_OPTIONS = ruled(
  z.object({ cursor: text }),
  (options) =>
    blank(options.cursor)
      ? {
          message: '--cursor must not be empty.',
          hint: 'Restart without --cursor.',
        }
      : null,
).transform((options) => ({ cursor: options.cursor?.trim() }))

const INCLUDE_VALUES = ['versions', 'comments'] as const
type IncludeValue = (typeof INCLUDE_VALUES)[number]

function includeItems(value: string | string[] | undefined): string[] {
  return arrayOption(value)
    .flatMap((raw) => raw.split(','))
    .map((item) => item.trim())
    .filter(Boolean)
}

export const ARTIFACT_READ_OPTIONS = ruled(
  z.object({ artifactVersion: text, offset: text, include: textList }),
  (options) =>
    blank(options.artifactVersion)
      ? {
          message: '--version must not be empty.',
          hint: 'Pass --version <version-id> or omit it for current content.',
        }
      : null,
  (options) =>
    options.offset !== undefined && !/^\d+$/.test(options.offset)
      ? {
          message: '--offset must be a non-negative integer.',
          hint: 'Retry with --offset set to next_offset from the previous response.',
        }
      : null,
  (options) => {
    const unsupported = includeItems(options.include).find(
      (item) => !INCLUDE_VALUES.includes(item as IncludeValue),
    )
    return unsupported === undefined
      ? null
      : {
          message: `Unsupported include value: ${unsupported}`,
          hint: 'Use --include versions or --include comments.',
        }
  },
).transform((options) => ({
  versionId: options.artifactVersion?.trim(),
  offset: options.offset,
  include: [...new Set(includeItems(options.include) as IncludeValue[])],
}))

export const MOVE_OPTIONS = ruled(
  z.object({ projectId: text, home: flag, keepVisibility: flag }),
  (options) => {
    const conflict = options.projectId !== undefined && Boolean(options.home)
    if (!conflict && options.home && options.keepVisibility)
      return {
        message: '--keep-visibility applies only to --project-id.',
        hint: 'Remove --keep-visibility, or move with --project-id <id>.',
      }
    if (!conflict && (options.projectId?.trim() || options.home)) return null
    return {
      message: 'Move destination is required.',
      hint: 'Choose exactly one destination: --project-id <id> or --home.',
      code: conflict ? 'destination_conflict' : 'invalid_destination',
    }
  },
).transform((options): CliMoveRequest => ({
  destination: options.home
    ? 'home'
    : { project_id: options.projectId!.trim() },
  ...(options.keepVisibility ? { keep_visibility: true } : {}),
}))

const projectVisibility = demand<ArtifactVisibility>(
  {
    message: '--visibility must be workspace or private.',
    hint: 'Retry with --visibility workspace or --visibility private.',
  },
  (value) => value === 'workspace' || value === 'private',
)

export const PROJECTS_CREATE_OPTIONS = z.object({
  visibility: projectVisibility.optional(),
  description: text,
})

export const CONFIG_GET_OPTIONS = z.object({
  scope: demand<'user' | 'repository' | 'effective'>(
    {
      message: 'Scope must be user, repository, or effective.',
      hint: 'Pass --scope user, --scope repository, or --scope effective.',
    },
    (value) =>
      value === 'user' || value === 'repository' || value === 'effective',
  ).optional(),
})

export const COMMENTS_LIST_OPTIONS = ruled(
  z.object({
    threadId: text,
    before: text,
    limit: text,
    aroundMessageId: text,
  }),
  (options) => {
    const given = Object.values(options).filter(
      (value) => value !== undefined,
    ) as string[]
    const paged = Boolean(options.before || options.aroundMessageId)
    const valid =
      given.every((value) => value.length > 0) &&
      (given.length === 0 || Boolean(options.threadId)) &&
      !(
        options.before !== undefined && options.aroundMessageId !== undefined
      ) &&
      (options.limit === undefined ||
        (/^[1-9]\d*$/.test(options.limit) &&
          Number(options.limit) <= 50 &&
          paged))
    return valid
      ? null
      : {
          message: 'Invalid comment page options.',
          hint: 'Use --thread-id with --before or --around-message-id and a limit from 1 to 50.',
        }
  },
).transform((options) => ({
  thread_id: options.threadId,
  before: options.before,
  limit: options.limit,
  around_message_id: options.aroundMessageId,
}))

export const COMMENTS_POST_OPTIONS = ruled(
  z.object({
    body: demand<string>(
      {
        message: 'A comment body is required.',
        hint: 'Retry with --body <text>.',
      },
      (value) => typeof value === 'string' && value.trim().length > 0,
    ),
    replyTo: text,
    quote: text,
    quoteBefore: text,
    quoteAfter: text,
    agent: text,
  }),
  (options) =>
    options.quote !== undefined && options.replyTo !== undefined
      ? {
          message: 'Choose either --quote or --reply-to.',
          hint: 'A quote anchors a new thread; a reply joins an existing thread. Remove one and retry.',
        }
      : null,
  (options) =>
    options.quote === undefined &&
    (options.quoteBefore !== undefined || options.quoteAfter !== undefined)
      ? {
          message: '--quote-before and --quote-after require --quote.',
          hint: 'Add --quote <text>, or remove the context options.',
        }
      : null,
)

function requiredText(message: string, hint: string): z.ZodType<string> {
  return demand<string>(
    { message, hint },
    (value) => typeof value === 'string' && value.trim().length > 0,
  )
}

export const COMMENTS_EDIT_OPTIONS = z
  .object({
    messageId: requiredText(
      '--message-id is required.',
      'Run comments list and retry with a listed message_id.',
    ),
    body: requiredText(
      '--body is required.',
      'Pass --body <text> with the updated comment.',
    ),
  })
  .transform((options) => ({
    messageId: options.messageId.trim(),
    body: options.body.trim(),
  }))

const requiredThreadId = requiredText(
  '--thread-id is required.',
  'Run comments list and retry with a listed thread_id.',
)

export const COMMENTS_THREAD_OPTIONS = z
  .object({ threadId: requiredThreadId })
  .transform((options) => ({ threadId: options.threadId.trim() }))

export const COMMENTS_DELETE_OPTIONS = ruled(
  z.object({ threadId: requiredThreadId, messageId: text }),
  (options) =>
    blank(options.messageId)
      ? {
          message: '--message-id cannot be empty.',
          hint: 'Run comments list and retry with a listed message_id.',
        }
      : null,
).transform((options) => ({
  threadId: options.threadId.trim(),
  messageId: options.messageId?.trim(),
}))

function emailList(value: string | string[] | undefined): string[] {
  return arrayOption(value)
    .map((email) => email.trim())
    .filter(Boolean)
}

const BLANK_EMAIL: OptionFault = {
  message: 'Email option must not be blank.',
  hint: 'Pass a non-empty email address.',
}

function blankEmails(value: string | string[] | undefined): OptionRuleResult {
  return value !== undefined && emailList(value).length === 0
    ? BLANK_EMAIL
    : null
}

const EDIT_VISIBILITIES = ['private', 'workspace', 'project', 'link'] as const

export const EDIT_OPTIONS = ruled(
  z.object({
    retainVersions: text,
    linkExpiresAt: text,
    noLinkExpiry: flag,
    title: text,
    visibility: text,
    grantEmail: textList,
    revokeEmail: textList,
    projectId: text,
    home: flag,
  }),
  (options) =>
    options.retainVersions !== undefined &&
    options.retainVersions !== 'all' &&
    (!/^[1-9]\d*$/.test(options.retainVersions) ||
      !Number.isSafeInteger(Number(options.retainVersions)))
      ? {
          message: '--retain-versions must be a positive integer or all.',
          hint: 'Pass --retain-versions 1 or --retain-versions all.',
        }
      : null,
  (options) =>
    options.linkExpiresAt !== undefined && options.noLinkExpiry === true
      ? {
          message: 'Choose only one link expiry option.',
          hint: 'Pass --link-expires-at <RFC3339 UTC> or --no-link-expiry, not both.',
        }
      : null,
  (options) =>
    options.visibility !== undefined &&
    !EDIT_VISIBILITIES.includes(
      options.visibility.trim() as (typeof EDIT_VISIBILITIES)[number],
    )
      ? {
          message: '--visibility must be private, workspace, project, or link.',
          hint: 'Retry with --visibility private, --visibility workspace, --visibility project, or --visibility link.',
        }
      : null,
  (options) => blankEmails(options.grantEmail),
  (options) => blankEmails(options.revokeEmail),
  (options) =>
    options.projectId !== undefined && Boolean(options.home)
      ? {
          message: 'Edit destination is conflicting.',
          hint: 'Choose either --project-id <id> or --home.',
          code: 'destination_conflict',
        }
      : null,
  (options) =>
    !options.home && blank(options.projectId)
      ? {
          message: '--project-id must not be blank.',
          hint: 'Retry with an active project id from projects list, or use --home.',
          code: 'invalid_destination',
        }
      : null,
  (options) =>
    editChanges(options).length === 0
      ? {
          message: 'At least one edit option is required.',
          hint: 'Pass --title, --visibility, --link-expires-at, --no-link-expiry, --retain-versions, --grant-email, --revoke-email, --project-id, or --home.',
        }
      : null,
).transform((options): CliEditRequest => {
  const body: CliEditRequest = {}
  if (options.retainVersions !== undefined)
    body.retain_versions =
      options.retainVersions === 'all' ? null : Number(options.retainVersions)
  if (options.title !== undefined) body.title = options.title
  if (options.visibility !== undefined)
    body.visibility = options.visibility.trim() as CliEditRequest['visibility']
  if (options.linkExpiresAt !== undefined)
    body.link_expires_at = options.linkExpiresAt
  else if (options.noLinkExpiry === true) body.link_expires_at = null
  if (options.grantEmail !== undefined)
    body.add_emails = emailList(options.grantEmail)
  if (options.revokeEmail !== undefined)
    body.remove_emails = emailList(options.revokeEmail)
  if (options.home) body.destination = 'home'
  else if (options.projectId !== undefined)
    body.destination = { project_id: options.projectId.trim() }
  return body
})

function editChanges(options: {
  retainVersions?: string | undefined
  linkExpiresAt?: string | undefined
  noLinkExpiry?: boolean | undefined
  title?: string | undefined
  visibility?: string | undefined
  grantEmail?: string | string[] | undefined
  revokeEmail?: string | string[] | undefined
  projectId?: string | undefined
  home?: boolean | undefined
}): unknown[] {
  return [
    options.retainVersions,
    options.title,
    options.visibility,
    options.linkExpiresAt,
    options.noLinkExpiry === true ? true : undefined,
    options.grantEmail,
    options.revokeEmail,
    options.home ? true : undefined,
    options.home ? undefined : options.projectId,
  ].filter((value) => value !== undefined)
}

export const PROJECTS_EDIT_OPTIONS = ruled(
  z.object({
    name: text,
    description: text,
    visibility: text,
    workspaceDefaultRole: text,
    addEmail: textList,
    removeEmail: textList,
    archive: flag,
    unarchive: flag,
  }),
  (options) =>
    blank(options.name)
      ? {
          message: '--name must not be blank.',
          hint: 'Retry with a non-empty project name.',
        }
      : null,
  (options) =>
    options.visibility !== undefined &&
    options.visibility.trim() !== 'workspace' &&
    options.visibility.trim() !== 'private'
      ? {
          message: '--visibility must be workspace or private.',
          hint: 'Retry with --visibility workspace or --visibility private.',
        }
      : null,
  (options) =>
    options.workspaceDefaultRole !== undefined &&
    options.workspaceDefaultRole.trim() !== 'viewer' &&
    options.workspaceDefaultRole.trim() !== 'contributor'
      ? {
          message: '--workspace-default-role must be viewer or contributor.',
          hint: 'Retry with --workspace-default-role viewer or --workspace-default-role contributor.',
        }
      : null,
  (options) => blankEmails(options.addEmail),
  (options) => blankEmails(options.removeEmail),
  (options) =>
    options.archive && options.unarchive
      ? {
          message: 'Archive state is conflicting.',
          hint: 'Choose either --archive or --unarchive.',
        }
      : null,
  (options) =>
    [
      options.name,
      options.description,
      options.visibility,
      options.workspaceDefaultRole,
      options.addEmail,
      options.removeEmail,
      options.archive ? true : undefined,
      options.unarchive ? true : undefined,
    ].every((value) => value === undefined)
      ? {
          message: 'At least one project edit option is required.',
          hint: 'Pass --name, --description, --visibility, --workspace-default-role, --add-email, --remove-email, --archive, or --unarchive.',
        }
      : null,
).transform((options): ProjectEditRequest => {
  const body: ProjectEditRequest = {}
  if (options.name !== undefined) body.name = options.name.trim()
  if (options.description !== undefined) body.description = options.description
  if (options.visibility !== undefined)
    body.base_visibility = options.visibility.trim() as ArtifactVisibility
  if (options.workspaceDefaultRole !== undefined)
    body.workspace_default_role =
      options.workspaceDefaultRole.trim() === 'viewer'
        ? 'viewer'
        : 'contributor'
  if (options.addEmail !== undefined)
    body.add_emails = emailList(options.addEmail)
  if (options.removeEmail !== undefined)
    body.remove_emails = emailList(options.removeEmail)
  if (options.archive) body.archived = true
  if (options.unarchive) body.archived = false
  return body
})

export const ARTIFACTS_LIST_OPTIONS = ruled(
  z.object({
    projectId: text,
    home: flag,
    query: text,
    q: text,
    ownerUserIds: textList,
    dateField: text,
    days: text,
    from: text,
    to: text,
    cursor: text,
  }),
  (options) =>
    blank(options.projectId)
      ? {
          message: '--project-id must not be empty.',
          hint: 'Pass --project-id <id>, use --home, or omit the destination filter.',
        }
      : null,
  (options) =>
    options.projectId !== undefined && Boolean(options.home)
      ? {
          message: 'Artifact list destination is ambiguous.',
          hint: 'Choose only one destination filter: --project-id <id> or --home.',
          code: 'destination_conflict',
        }
      : null,
  (options) =>
    blank(options.query)
      ? {
          message: '--query must not be empty.',
          hint: 'Pass --query <text> or omit --query.',
        }
      : null,
  (options) => {
    const search = searchFilters(options)
    const validated = ArtifactsListQuerySchema.safeParse({
      ...search,
      query: options.query?.trim(),
    })
    return validated.success &&
      !Object.values(search).some((value) => value === '')
      ? null
      : {
          message: 'Invalid search filters.',
          hint: 'Use --q for body search or --query for titles, not both; supply nonblank values and a valid period.',
        }
  },
).transform((options) => ({
  home: Boolean(options.home),
  projectId: options.projectId?.trim(),
  query: options.query?.trim(),
  search: searchFilters(options),
  cursor: options.cursor?.trim(),
}))

function searchFilters(options: {
  q?: string | undefined
  ownerUserIds?: string | string[] | undefined
  dateField?: string | undefined
  days?: string | undefined
  from?: string | undefined
  to?: string | undefined
}): {
  q: string | undefined
  owner_user_ids: string[] | undefined
  date_field: string | undefined
  days: string | undefined
  from: string | undefined
  to: string | undefined
} {
  return {
    q: options.q?.trim(),
    owner_user_ids:
      options.ownerUserIds === undefined
        ? undefined
        : arrayOption(options.ownerUserIds).map((id) => id.trim()),
    date_field: options.dateField?.trim(),
    days: options.days?.trim(),
    from: options.from?.trim(),
    to: options.to?.trim(),
  }
}

type Visibility = z.infer<typeof VisibilitySchema>

function shareKeyOf(value: string | true | undefined): string | null {
  if (value === undefined) return null
  return typeof value === 'string' ? value.trim() : ''
}

export const SHARE_OPTIONS = ruled(
  z.object({
    key: z.union([z.string(), z.literal(true)]).optional(),
    linkExpiresAt: text,
    noLinkExpiry: flag,
    project: text,
    visibility: text,
  }),
  (options) =>
    options.linkExpiresAt !== undefined && options.noLinkExpiry === true
      ? {
          message: 'Choose only one link expiry option.',
          hint: 'Pass --link-expires-at <RFC3339 UTC> or --no-link-expiry, not both.',
        }
      : null,
  (options) => {
    const key = shareKeyOf(options.key)
    return key === null ||
      (key.length > 0 && key.length <= ARTIFACT_KEY_MAX_LENGTH)
      ? null
      : {
          message: `--key must be 1-${ARTIFACT_KEY_MAX_LENGTH} characters after trimming.`,
          hint: 'Pass a short stable identifier, like a job name or PR number.',
        }
  },
  (options) =>
    options.project !== undefined && options.project.trim() === ''
      ? {
          message: '--project requires a value.',
          hint: 'Pass --project <name> and retry.',
        }
      : null,
  (options) =>
    options.key !== undefined &&
    options.visibility !== undefined &&
    !VisibilitySchema.safeParse(options.visibility).success
      ? {
          message: 'Invalid visibility.',
          hint: 'Use private, workspace, project, or link.',
        }
      : null,
).transform((options) => ({
  shareKey: shareKeyOf(options.key),
  linkExpiresAt: options.linkExpiresAt,
  noLinkExpiry: options.noLinkExpiry === true,
  projectName: options.project?.trim(),
  visibility: options.visibility,
  keyVisibility:
    options.key !== undefined && options.visibility !== undefined
      ? (options.visibility as Visibility)
      : undefined,
}))
