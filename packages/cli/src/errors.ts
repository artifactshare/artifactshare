import {
  BOT_TOKEN_PREFIX,
  CLI_INVOCATION,
  DEFAULT_BASE_URL,
  TOKEN_ENV_VAR,
  TOKEN_OPTION,
} from './constants.js'
import type {
  ApiErrorOptions,
  AuthRecoveryData,
  CliError,
  CliErrorArgs,
  CredentialSource,
  DeviceAuthErrorDetails,
  PendingDeviceAuth,
  ProfileCredentialSource,
} from './types.js'
import type { ApiErrorCode } from '@artifactshare/contract'
import {
  ApiErrorResponseSchema,
  VisibilitySchema,
  asApiErrorCode,
} from '@artifactshare/contract'
import { isProfileCredentialSource } from './types.js'
import { isContract, isRecord } from './validators.js'

const PROJECTS_LIST_COMMAND = `${CLI_INVOCATION} projects list --json`

// `auth_required` is the CLI JSON contract's code for "not signed in", so a
// bot profile that can never sign in reports it too. `details.reauth_reason`
// is what separates the two cases for callers, so the reasons are one named
// union with one reader instead of bare strings on both sides.
const REAUTH_REASONS = [
  'bot_credential_invalid',
  'profile_token_invalid_or_expired',
] as const

export type ReauthReason = (typeof REAUTH_REASONS)[number]

export function reauthReasonOf(error: CliError): ReauthReason | null {
  const reason = error.details?.reauth_reason
  return REAUTH_REASONS.find((known) => known === reason) ?? null
}

export type ProjectNameCandidate = {
  project_id: string
  name: string | null
  updated_at: string | null
}

function apiError(body: unknown): {
  code: ApiErrorCode | null
  rawCode: string | null
  message: string | undefined
} {
  const contracted = isContract(ApiErrorResponseSchema, body)
    ? body.error
    : undefined
  const record = isRecord(body) ? body : undefined
  const error = contracted ?? record?.error
  const rawCode = normalizeApiCode(
    typeof error === 'string'
      ? error
      : isRecord(error)
        ? error.code
        : undefined,
  )
  return {
    code: asApiErrorCode(rawCode),
    rawCode,
    message:
      isRecord(error) && typeof error.message === 'string'
        ? error.message
        : undefined,
  }
}

const UPLOAD_TOO_LARGE_CODES: readonly ApiErrorCode[] = [
  'too-large',
  'file-too-large',
]

const UPLOAD_VALIDATION_CODES: readonly ApiErrorCode[] = [
  'unsupported-type',
  'invalid-key',
  'invalid-path',
  'missing-entrypoint',
  'invalid-form-data',
  'invalid-visibility',
  'invalid-grants',
  'missing-file',
  'invalid-artifact-kind',
  'unknown-artifact-kind',
  'too-many-parts',
  'workspace-unavailable',
]

export function mapApiError(
  status: number,
  body: unknown,
  options: ApiErrorOptions = {},
): CliError {
  const { code: apiCode, rawCode, message: apiMessage } = apiError(body)
  const skillError = apiCode ? SKILL_API_ERRORS.get(apiCode) : undefined
  if (skillError) {
    const raw = isRecord(body) && isRecord(body.error) ? body.error : undefined
    return cliError({
      ...skillError,
      message: apiMessage ?? skillError.message,
      ...(raw && isRecord(raw.details) ? { details: raw.details } : {}),
    })
  }
  if (
    status === 409 &&
    apiCode === 'key-visibility-mismatch' &&
    options.artifactTarget &&
    options.operation === 'share'
  ) {
    const raw = isRecord(body) && isRecord(body.error) ? body.error : undefined
    const details = raw && isRecord(raw.details) ? raw.details : undefined
    const requested = VisibilitySchema.safeParse(details?.requested_visibility)
    const current = VisibilitySchema.safeParse(details?.current_visibility)
    if (
      details &&
      typeof details.artifact_id === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(details.artifact_id) &&
      requested.success &&
      current.success
    ) {
      const expiry = options.linkExpiresAt
      const expiryOption =
        requested.data !== 'link'
          ? ''
          : expiry !== undefined
            ? ` --link-expires-at ${/^[A-Za-z0-9:.-]+$/.test(expiry) ? expiry : "'" + expiry.replaceAll("'", "'\\''") + "'"}`
            : options.noLinkExpiry === true
              ? ' --no-link-expiry'
              : ''
      const command = `${CLI_INVOCATION} edit ${details.artifact_id} --visibility ${requested.data}${expiryOption} --json`
      const requiresHuman = details.requires_human === true
      return cliError({
        code: 'key_visibility_mismatch',
        message:
          'Resending does not change visibility. No version was created.',
        why: `The artifact visibility is ${current.data}; --visibility requested ${requested.data}.`,
        hint: requiresHuman
          ? `Ask a person with a human credential to run ${command}`
          : `To change visibility intentionally, run ${command}`,
        agentRecoverable: !requiresHuman,
        requiresHuman,
        recovery: requiresHuman
          ? { kind: 'ask_human' }
          : { kind: 'run_command', command },
        details,
      })
    }
  }
  if (apiCode === 'search_daily_limit_exceeded') {
    const raw = isRecord(body) && isRecord(body.error) ? body.error : undefined
    return cliError({
      code: apiCode,
      message: apiMessage ?? 'Daily search limit reached.',
      why: 'The daily search budget is exhausted.',
      hint: 'Wait until retry_at before searching again.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'retry_later' },
      ...(raw && isRecord(raw.details) ? { details: raw.details } : {}),
    })
  }
  if (apiCode === 'rate-limited' || apiCode === 'thread-capacity') {
    const raw = isRecord(body) && isRecord(body.error) ? body.error : undefined
    const details = raw && isRecord(raw.details) ? raw.details : undefined
    return cliError({
      code: apiCode === 'rate-limited' ? 'rate_limited' : 'thread_capacity',
      message: apiMessage ?? 'Comment posting refused.',
      why:
        apiCode === 'rate-limited'
          ? 'The comment posting limit for this minute was reached.'
          : 'This thread has reached its capacity of 500 stored messages.',
      hint:
        apiCode === 'rate-limited'
          ? 'Wait until retry_at before retrying the unsent comment.'
          : 'Start a new thread, or delete messages from this thread before replying.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: {
        kind: apiCode === 'rate-limited' ? 'retry_later' : 'change_input',
      },
      ...(details ? { details } : {}),
    })
  }
  if (status === 401) {
    if (!options.authenticated) {
      return authRequiredError(options.baseUrl ?? DEFAULT_BASE_URL)
    }
    const source = options.credentialSource
    const profile = options.profile
    if (
      typeof profile === 'string' &&
      profile.length > 0 &&
      isProfileCredentialSource(source) &&
      options.profileCredentialKind !== 'api_token'
    ) {
      if (options.botProfile) {
        return botReauthRequiredError(profile)
      }
      return profileReauthRequiredError(
        options.baseUrl ?? DEFAULT_BASE_URL,
        source,
        profile,
      )
    }
    return tokenInvalidError()
  }
  if (apiCode === 'self-upload-disabled') {
    return cliError({
      code: 'self_upload_disabled',
      message: 'This account cannot upload its own files.',
      why: 'Email-code sign-in creates a viewer workspace for shared files only.',
      hint: 'Sign in with Google or Microsoft on the Artifact Share website, then retry share.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
      details: { limit: 'self_upload' },
    })
  }
  if (apiCode === 'workspace-access-revoked') {
    return cliError({
      code: 'workspace_access_revoked',
      message: apiMessage ?? 'Your access to this workspace has been revoked.',
      why: 'Artifact Share revoked this account’s workspace membership.',
      hint: 'Ask a workspace administrator to restore membership, then retry share.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    })
  }
  if (apiCode === 'contributor-limit-exceeded') {
    return cliError({
      code: 'contributor_limit_exceeded',
      message:
        apiMessage ??
        'This workspace cannot add more contributors. Contact the Artifact Share team.',
      why: 'This workspace cannot add more contributors.',
      hint: 'Contact the Artifact Share team, then retry.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    })
  }
  if (apiCode === 'quota-exceeded') {
    const rawError = isRecord(body) ? body.error : undefined
    const apiDetails =
      isRecord(rawError) && isRecord(rawError.details)
        ? rawError.details
        : undefined
    const upgradeRequest = isRecord(apiDetails?.upgrade_request)
      ? apiDetails.upgrade_request
      : undefined
    return cliError({
      code: 'storage_limit_exceeded',
      message: 'Storage quota is exceeded.',
      why: 'The workspace does not have enough remaining storage for this upload.',
      hint: 'Reduce the artifact size or ask an administrator to increase storage.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
      ...(upgradeRequest
        ? { details: { upgrade_request: upgradeRequest } }
        : {}),
    })
  }
  if (apiCode !== null && UPLOAD_TOO_LARGE_CODES.includes(apiCode)) {
    return cliError({
      code: 'file_too_large',
      message: apiMessage ?? 'The upload is too large.',
      why: 'The selected file or directory exceeds the current upload limit.',
      hint: 'Reduce generated files and retry.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'too-many-files') {
    return cliError({
      code: 'file_count_exceeded',
      message: apiMessage ?? 'Too many files in the static site bundle.',
      why: 'The directory exceeds the static site file count limit.',
      hint: 'Remove generated assets and retry with fewer files.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'invalid-container') {
    return cliError({
      code: 'project_not_found',
      message: apiMessage ?? 'The share destination is invalid.',
      why: 'The project ID does not exist or is not available in this workspace.',
      hint: 'Retry with a valid --project-id or use --home.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'thread-not-found') {
    return cliError({
      code: 'thread_not_found',
      message: apiMessage ?? 'Comment thread was not found.',
      why: 'No comment thread with that ID exists on this artifact.',
      hint: `Run ${CLI_INVOCATION} comments list <artifact-id> --json and retry with a listed thread id.`,
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'message-not-found') {
    return cliError({
      code: 'message_not_found',
      message: apiMessage ?? 'Comment message was not found.',
      why: 'No comment message with that ID exists in the selected thread.',
      hint: `Run ${CLI_INVOCATION} comments list <artifact-id> --json and retry with a listed message_id.`,
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'thread-resolved') {
    return cliError({
      code: 'thread_resolved',
      message: apiMessage ?? 'Comment thread is resolved.',
      why: 'Resolved threads do not accept new replies.',
      hint: 'Reopen the thread in the viewer first, or start a new thread without --reply-to.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'invalid-comment') {
    return validationError(
      apiMessage ?? 'Invalid comment payload.',
      'Check the comment body and IDs, then retry.',
    )
  }
  if (apiCode === 'quote-unsupported') {
    return cliError({
      code: 'quote_unsupported',
      message: apiMessage ?? 'This artifact does not support quoted comments.',
      why: 'Quoted-text comments work only on single-file Markdown or HTML artifacts.',
      hint: 'Retry without --quote to comment on the whole artifact.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'quote-not-found') {
    return cliError({
      code: 'quote_not_found',
      message: apiMessage ?? 'The quoted text was not found in the artifact.',
      why: 'The --quote value must match the artifact text exactly.',
      hint: `Copy the exact text from ${CLI_INVOCATION} artifacts get <artifact-id>, or add --quote-before / --quote-after to pick the right occurrence.`,
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (options.artifactTarget && (apiCode === 'not-found' || status === 404)) {
    return cliError({
      code: 'target_not_found',
      message: apiMessage ?? 'Artifact target was not found.',
      why: 'The specified artifact does not exist or is not available in the current workspace.',
      hint: 'Retry with an artifact ID or share URL that this account can access.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (options.projectTarget && (apiCode === 'not-found' || status === 404)) {
    return cliError({
      code: 'target_not_found',
      message: apiMessage ?? 'Project target was not found.',
      why: 'The specified project does not exist or is not available in the current workspace.',
      hint: `Run ${PROJECTS_LIST_COMMAND}, then retry with a listed project id.`,
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'run_command', command: PROJECTS_LIST_COMMAND },
    })
  }
  if (options.artifactTarget && apiCode === 'unsupported-kind') {
    return cliError({
      code: 'unsupported_kind',
      message:
        apiMessage ?? 'This artifact cannot be read as a single source file.',
      why: 'Static sites, other multi-file artifacts, PDFs and videos do not have one Markdown or HTML source to read back.',
      hint: 'Run download <artifact> to save the original files (a PDF or video downloads as its original .pdf or .mp4), or open the share URL in a browser.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (options.artifactTarget && apiCode === 'version-removed') {
    return cliError({
      code: 'version_removed',
      message: apiMessage ?? 'This version was removed by retention.',
      why: 'Retention permanently removed the selected version.',
      hint: 'Omit --version to inspect current content.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (options.artifactTarget && apiCode === 'source-unavailable') {
    return cliError({
      code: 'source_unavailable',
      message: apiMessage ?? 'Artifact source is unavailable.',
      why: 'The requested version exists but its stored source could not be read.',
      hint: 'Retry later. If this repeats, open the share URL and check the artifact.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'retry_later' },
    })
  }
  if (options.artifactTarget && apiCode === 'copy-forbidden') {
    const append = options.operation === 'append'
    return cliError({
      code: 'artifact_kind_mismatch',
      message:
        apiMessage ??
        (append
          ? 'Append only supports single-file Markdown or HTML artifacts.'
          : 'The selected artifact cannot be updated with this input.'),
      why: append
        ? 'Static sites do not have one source file to append to.'
        : 'Single-file artifacts must be updated with a file, and static-site artifacts must be updated with a directory.',
      hint: append
        ? 'Use update to replace the full source, or append to a single Markdown or HTML artifact.'
        : 'Retry with the same kind of input that was used to create the artifact.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (
    options.artifactTarget &&
    ['append', 'update', 'share'].includes(options.operation ?? '') &&
    apiCode === 'version_conflict'
  ) {
    const rawError = isRecord(body) ? body.error : undefined
    const current = isRecord(rawError) ? rawError.details : undefined
    const currentVersionId =
      isRecord(current) && typeof current.current_version_id === 'string'
        ? current.current_version_id
        : null
    return cliError({
      code: 'version_conflict',
      message: apiMessage ?? 'The artifact changed before the update.',
      why: currentVersionId
        ? `The current version is ${currentVersionId}.`
        : 'Another update was committed first.',
      hint:
        options.operation === 'append'
          ? 'Run the same append command again to append to the latest content.'
          : 'Read the current version, reapply your changes, and retry with its version id.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: {
        kind: options.operation === 'append' ? 'retry_later' : 'change_input',
      },
      ...(currentVersionId
        ? { details: { current_version_id: currentVersionId } }
        : {}),
    })
  }
  if (apiCode === 'project-limit-reached') {
    const rawError = isRecord(body) ? body.error : undefined
    const apiDetails =
      isRecord(rawError) && isRecord(rawError.details)
        ? rawError.details
        : undefined
    const upgradeRequest = isRecord(apiDetails?.upgrade_request)
      ? apiDetails.upgrade_request
      : undefined
    return cliError({
      code: 'project_limit_reached',
      message:
        apiMessage ??
        "You've reached your plan's project limit. Upgrade your plan or archive existing projects.",
      why: 'The workspace already has the maximum number of active projects allowed by its plan.',
      hint: 'Archive an existing project, upgrade the workspace plan, or choose a different project.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'change_input' },
      ...(upgradeRequest
        ? { details: { upgrade_request: upgradeRequest } }
        : {}),
    })
  }
  if (apiCode === 'link-publish-rate-limited') {
    return cliError({
      code: 'link_publish_rate_limited',
      message:
        apiMessage ??
        'This new workspace has reached its daily link share limit.',
      why: 'New Free workspaces may publish a bounded number of links per day; the limit protects link sharing from abuse.',
      hint: 'Share with specific people now and retry the link visibility after the window passes (about a day), or ask the owner about the workspace plan.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'retry_later' },
    })
  }
  if (
    apiCode === 'link-sharing-disabled' ||
    apiCode === 'link-expiry-invalid'
  ) {
    const code = apiCode.replaceAll('-', '_')
    return cliError({
      code,
      message: apiMessage ?? 'The link sharing option is invalid.',
      why:
        apiCode === 'link-sharing-disabled'
          ? 'Link sharing is paused for this workspace; the owner or a Team admin can resume it.'
          : 'The requested link expiry does not match the link sharing policy.',
      hint:
        apiCode === 'link-expiry-invalid'
          ? 'Pass a future RFC3339 UTC timestamp within the workspace maximum, or use --no-link-expiry when unlimited expiry is allowed.'
          : 'Ask a workspace owner or administrator to review the workspace plan or link sharing policy.',
      agentRecoverable: apiCode === 'link-expiry-invalid',
      requiresHuman: apiCode !== 'link-expiry-invalid',
      recovery:
        apiCode === 'link-expiry-invalid'
          ? { kind: 'change_input' }
          : { kind: 'ask_human' },
    })
  }
  if (apiCode === 'feature-disabled') {
    return cliError({
      code: 'feature_disabled',
      message: apiMessage ?? 'This feature is not enabled for the workspace.',
      why: 'The workspace has not turned on the feature this command uses.',
      hint: 'Ask a workspace admin to turn the feature on, then retry.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    })
  }
  if (apiCode === 'invalid-skill') {
    const raw = isRecord(body) && isRecord(body.error) ? body.error : undefined
    return cliError({
      code: 'invalid_skill',
      message: apiMessage ?? 'The skill folder is not valid.',
      why: 'SKILL.md frontmatter needs a name and a description, and every script it declares must be a file in the folder with a known kind and size.',
      hint: 'Fix the problem in details.path and publish again.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
      ...(raw && isRecord(raw.details) ? { details: raw.details } : {}),
    })
  }
  if (apiCode === 'forbidden' || status === 403) {
    return cliError({
      code: 'forbidden',
      message: apiMessage ?? 'You do not have permission to do that.',
      why: 'The current account is not allowed to change this comment or artifact.',
      hint: 'Use an account with permission, or ask the artifact owner or a workspace admin to make the change.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    })
  }
  if (apiCode === 'key-target-moved') {
    return cliError({
      code: 'key_target_moved',
      message: apiMessage ?? 'The artifact for this key moved.',
      why: 'The artifact this key points to now lives in a different destination, so the key no longer updates it.',
      hint: 'Find the artifact with resolve --json, then update it by ID or share with a new key.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'key-kind-mismatch') {
    return cliError({
      code: 'key_kind_mismatch',
      message: apiMessage ?? 'The artifact for this key is a different kind.',
      why: 'The key points to an artifact whose kind (single file or static site) does not match this input.',
      hint: 'Check the existing artifact by ID, or share with a new key.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'key-conflict') {
    return cliError({
      code: 'key_conflict',
      message: apiMessage ?? 'Another share created this key first.',
      why: 'Two share commands raced to create the same key, and the other one won.',
      hint: 'Retry the same command; it will update the artifact the other share created.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'retry_later' },
    })
  }
  if (apiCode === 'invalid-destination') {
    return cliError({
      code: 'invalid_destination',
      message: apiMessage ?? 'The move destination is invalid.',
      why: 'The destination project does not exist, is archived, or is not available in this workspace.',
      hint: `Run ${PROJECTS_LIST_COMMAND}, then retry with --project-id <id> or --home.`,
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'run_command', command: PROJECTS_LIST_COMMAND },
    })
  }
  if (options.editSettings && apiCode === 'invalid-visibility') {
    return cliError({
      code: 'validation_failed',
      message:
        apiMessage ??
        'Project visibility requires the artifact to be in a project.',
      why: 'Project visibility requires project placement after the edit.',
      hint: 'Use edit <id> --project-id <id> --visibility project, or move <id> --project-id <id> and retry --visibility project.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (options.editSettings && apiCode === 'workspace-unavailable') {
    return cliError({
      code: 'workspace_unavailable',
      message:
        apiMessage ?? 'Workspace visibility is unavailable for this account.',
      why: 'Personal Google accounts cannot share with a whole workspace.',
      hint: 'Retry with --visibility private and explicit --grant-email values.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (
    (options.editSettings || options.projectTarget) &&
    apiCode === 'too-many-grants'
  ) {
    return cliError({
      code: 'too_many_grants',
      message: apiMessage ?? 'Too many people are shared.',
      why: 'The target reached the maximum number of explicit viewers.',
      hint: 'Remove one or more viewers, or use a narrower set of email values.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (options.projectTarget && apiCode === 'project-archived') {
    return cliError({
      code: 'project_archived',
      message: apiMessage ?? 'Project is archived.',
      why: 'Archived projects must be unarchived before changing their settings or audience.',
      hint: 'Retry with --unarchive in the same command, or unarchive the project first.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'project-name-conflict') {
    return cliError({
      code: 'project_name_conflict',
      message: apiMessage ?? 'An active project with this name already exists.',
      why: 'Active project names must be unique within a workspace.',
      hint: 'Choose another name or archive the existing project first.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode !== null && UPLOAD_VALIDATION_CODES.includes(apiCode)) {
    return cliError({
      code: 'validation_failed',
      message: apiMessage ?? 'The upload input is invalid.',
      why: 'The file, directory, or share options failed server-side validation.',
      hint: 'Check the path, file types, and visibility options, then retry.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (
    options.artifactTarget &&
    (options.operation === 'update' || options.operation === 'share') &&
    status === 400 &&
    apiCode === 'expected-version-required'
  ) {
    return cliError({
      code: 'expected_version_required',
      message: apiMessage ?? 'Agent updates require the current version id.',
      why: 'Agent-preset updates require an expected version.',
      hint: 'Retry update or share --key with --expected-version <version-id>, using data.version.id from the previous successful share or update output. If that output is unavailable, for single-file HTML and Markdown artifacts, artifacts get <target> --json returns the current version as data.version_id. For static sites, download <target> --json returns it as data.version.id. Check the returned current content (data.content, or the downloaded files for static sites) and reapply your changes to it if it differs from what you edited. Pass the returned value as --expected-version.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (status === 400) {
    return cliError({
      code: 'validation_failed',
      message: apiMessage ?? 'The request input is invalid.',
      why: 'Artifact Share rejected the request as invalid.',
      hint: 'Check the command input and retry.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    })
  }
  if (apiCode === 'maintenance') {
    return cliError({
      code: 'maintenance',
      message: apiMessage ?? 'Artifact Share is currently under maintenance.',
      why: 'Artifact Share is temporarily unavailable while maintenance is in progress.',
      hint: 'Retry the same command in a few minutes.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'retry_later' },
      details: { status },
    })
  }
  return cliError({
    code: 'service_error',
    message: apiMessage ?? `Artifact Share returned HTTP ${status}.`,
    why: `The API request failed with status ${status}.`,
    hint: 'Check the input and retry. If this repeats, report the response code.',
    agentRecoverable: status >= 500,
    requiresHuman: status >= 500 ? false : status !== 400,
    recovery: { kind: status >= 500 ? 'retry_later' : 'change_input' },
    details: { status, api_code: rawCode },
  })
}

export function serviceError(message: string): CliError {
  return cliError({
    code: 'service_error',
    message,
    why: 'Artifact Share returned a success response without required fields.',
    hint: 'Retry with --json. If this repeats, report the response.',
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'retry_later' },
  })
}

export function tokensUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}/settings/tokens`
}

export function authRecoveryDetails(
  baseUrl: string,
  loginCommand = `${CLI_INVOCATION} login --profile default`,
): AuthRecoveryData {
  return {
    token_url: tokensUrl(baseUrl),
    env_var: TOKEN_ENV_VAR,
    login_command: loginCommand,
    agent_login_command: `${loginCommand} --preset agent`,
    token_option: TOKEN_OPTION,
  }
}

export function authRequiredError(baseUrl: string): CliError {
  const url = tokensUrl(baseUrl)
  return cliError({
    code: 'auth_required',
    message: 'Login is required.',
    why: `No ${TOKEN_ENV_VAR} or ${TOKEN_OPTION} value was provided.`,
    hint: `With a user present, run ${CLI_INVOCATION} login --profile default and ask them to approve in the browser; add --preset agent only to limit the credential to one project. In CI, issue a token at ${url} and inject ${TOKEN_ENV_VAR} or ${TOKEN_OPTION}. Shared agent platforms use a workspace-managed bot outside the model sandbox.`,
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: authRecoveryDetails(baseUrl),
  })
}

export function botReauthRequiredError(profile: string): CliError {
  return cliError({
    code: 'auth_required',
    message: 'The bot credential is no longer valid.',
    why: `The saved bot credential for profile "${profile}" is expired, was superseded by a reissue, or the bot was stopped.`,
    hint: `If a workspace administrator already reissued the bot token, import it: printf '%s' "$TOKEN" | ${CLI_INVOCATION} profiles import-token --profile ${profile} --force. Otherwise ask a workspace administrator to reissue the bot token.`,
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: {
      profile,
      reauth_reason: 'bot_credential_invalid' satisfies ReauthReason,
    },
  })
}

export function botTokenInvalidError(profile: string): CliError {
  return cliError({
    code: 'bot_token_invalid',
    message: 'The bot token was rejected.',
    why: 'The token is revoked (a newer reissue supersedes it), expired, or the bot was stopped.',
    hint: 'Ask a workspace administrator to reissue the bot token, then import the newly displayed token.',
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: { profile },
  })
}

export function botTokenNotImportedError(
  source: Extract<CredentialSource, 'env' | 'token_option'>,
): CliError {
  const fromEnv = source === 'env'
  const tokenVariable = fromEnv ? TOKEN_ENV_VAR : 'TOKEN'
  const importCommand = `printf '%s' "$${tokenVariable}" | ${CLI_INVOCATION} profiles import-token --profile bot`
  return cliError({
    code: 'bot_token_not_imported',
    message: 'This bot token has not been imported.',
    why: `${fromEnv ? TOKEN_ENV_VAR : TOKEN_OPTION} holds a workspace bot token (${BOT_TOKEN_PREFIX} prefix), which works only after profiles import-token exchanges it for a rotating credential. It was not sent.`,
    hint: `Import it once with ${importCommand}. The import consumes the displayed token. Then ${fromEnv ? `unset ${TOKEN_ENV_VAR}` : `drop ${TOKEN_OPTION}`} and pass --profile bot.`,
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'run_command', command: importCommand },
    details: { credential_source: source, import_command: importCommand },
  })
}

export function profileReauthRequiredError(
  baseUrl: string,
  source: ProfileCredentialSource,
  profile: string,
): CliError {
  const loginCommand = `${CLI_INVOCATION} login --profile ${profile}`
  return cliError({
    code: 'auth_required',
    message: 'Login is required.',
    why: `The saved credential for profile "${profile}" is invalid or expired.`,
    hint: `With a user present, run ${loginCommand}; the saved authorization preset is reused. In CI, issue a token at ${tokensUrl(baseUrl)} and inject ${TOKEN_ENV_VAR} or ${TOKEN_OPTION}. Shared agent platforms use a workspace-managed bot outside the model sandbox.`,
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: {
      ...authRecoveryDetails(baseUrl, loginCommand),
      credential_source: source,
      reauth_reason: 'profile_token_invalid_or_expired' satisfies ReauthReason,
      profile,
    },
  })
}

function deviceAuthErrorDetails(
  pending: PendingDeviceAuth,
): DeviceAuthErrorDetails {
  const openUrl = pending.verification_uri_complete ?? pending.verification_uri
  return {
    profile: pending.profile,
    verification_uri: pending.verification_uri,
    verification_uri_complete: pending.verification_uri_complete,
    user_code: pending.user_code,
    expires_at: pending.expires_at,
    interval_seconds: pending.interval_seconds,
    instruction: `Open ${openUrl} and enter code ${pending.user_code} to sign in.`,
    retry_hint:
      'After approval in the browser, rerun the same command to continue.',
  }
}

export function authRequiredWithDeviceAuthError(
  baseUrl: string,
  pending: PendingDeviceAuth,
  extraDetails: Record<string, unknown> = {},
): CliError {
  const device = deviceAuthErrorDetails(pending)
  const openUrl = pending.verification_uri_complete ?? pending.verification_uri
  return cliError({
    code: 'auth_required',
    message: 'Login is required.',
    why: `No ${TOKEN_ENV_VAR} or ${TOKEN_OPTION} value was provided.`,
    hint: `Open ${openUrl} and enter code ${pending.user_code}. ${device.retry_hint}`,
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: {
      ...authRecoveryDetails(
        baseUrl,
        `${CLI_INVOCATION} login --profile ${pending.profile}`,
      ),
      ...extraDetails,
      ...device,
    },
  })
}

export function tokenInvalidError(): CliError {
  return cliError({
    code: 'token_invalid',
    message: 'The bearer token is invalid or expired.',
    why: 'Artifact Share rejected the Authorization bearer token.',
    hint: `Refresh ${TOKEN_ENV_VAR} or sign in again, then retry.`,
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
  })
}

export function authDeniedError(profile: string): CliError {
  return cliError({
    code: 'auth_denied',
    message: 'Login was denied.',
    why: 'The device login request was denied in the browser.',
    hint: `Run ${CLI_INVOCATION} login --profile ${profile} again if you want to sign in.`,
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: {
      profile,
      suggested_command: `${CLI_INVOCATION} login --profile ${profile}`,
    },
  })
}

export function authExpiredError(profile: string): CliError {
  return cliError({
    code: 'auth_expired',
    message: 'Login expired.',
    why: 'The device login was not completed before the code expired.',
    hint: `Run ${CLI_INVOCATION} login --profile ${profile} again.`,
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: {
      profile,
      suggested_command: `${CLI_INVOCATION} login --profile ${profile}`,
    },
  })
}

export function authAccountMismatchError(
  profile: string,
  expectedEmail: string,
  actualEmail: string | null,
): CliError {
  const actual = actualEmail ?? 'an unknown account'
  return cliError({
    code: 'auth_account_mismatch',
    message:
      'The credential uses a different account than this profile expects.',
    why: `Profile "${profile}" is already associated with ${expectedEmail}, but the credential identifies ${actual}.`,
    hint: 'Use a credential for the expected account, or use another --profile name.',
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: {
      profile,
      expected_email: expectedEmail,
      actual_email: actualEmail,
    },
  })
}

export function profileNotFoundError(profile: string): CliError {
  return cliError({
    code: 'profile_not_found',
    message: `Profile "${profile}" was not found.`,
    why: 'No saved CLI profile has that name.',
    hint: `Run ${CLI_INVOCATION} profiles list to see saved profiles, or ${CLI_INVOCATION} login --profile ${profile} to create it.`,
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'change_input' },
    details: { profile },
  })
}

type TokenStoreFailureCause =
  | 'native_store_unavailable'
  | 'store_operation_failed'
  | 'config_write_failed'
  | 'credential_store_unavailable_or_failed'

export function tokenStoreUnavailableError(
  profile?: string,
  cause: TokenStoreFailureCause = 'credential_store_unavailable_or_failed',
  platform: NodeJS.Platform = process.platform,
): CliError {
  const hint =
    cause === 'config_write_failed'
      ? 'Check that the resolved configuration directory is private and writable, then retry.'
      : cause === 'store_operation_failed'
        ? 'Retry the credential operation. If it continues to fail, check access to the configured credential store and configuration directory.'
        : platform === 'win32'
          ? 'Windows requires Credential Manager for saved profiles. Check that Windows PowerShell 5.1 and Credential Manager are available, then retry.'
          : `Configure an OS credential store, or rerun login with --allow-plaintext-token-store only if this machine is trusted.`
  const retryable =
    cause === 'store_operation_failed' || cause === 'config_write_failed'
  return cliError({
    code: 'token_store_unavailable',
    message: 'No safe token store is available.',
    why: 'Artifact Share could not use an OS credential store for this environment.',
    hint,
    agentRecoverable: retryable,
    requiresHuman: !retryable,
    recovery: retryable ? { kind: 'retry_later' } : { kind: 'ask_human' },
    details: {
      cause,
      platform,
      ...(profile ? { profile } : {}),
    },
  })
}

export function configCorruptError(path: string): CliError {
  return cliError({
    code: 'config_corrupt',
    message: 'The user configuration file could not be read.',
    why: `${path} is not a JSON object with valid profiles, so saving would drop every other profile and setting in it.`,
    hint: `Fix ${path}, or move it aside and log in again, then retry.`,
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'change_input' },
    details: { cause: 'config_corrupt', path },
  })
}

export function configHomeUnavailableError(profile?: string): CliError {
  return cliError({
    code: 'config_home_unavailable',
    message: 'The user configuration directory could not be resolved.',
    why: 'Artifact Share could not resolve a home directory for profile configuration or the plaintext token fallback.',
    hint: 'Set ARTIFACTSHARE_CONFIG_HOME to a private directory owned by the current user, then retry.',
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'change_input' },
    details: {
      cause: 'config_home_unresolved',
      platform: process.platform,
      ...(profile ? { profile } : {}),
    },
  })
}

export function skillUpdateConflictError(path: string): CliError {
  return cliError({
    code: 'skill_update_conflict',
    message: `The skill folder at ${path} has an ownership or path conflict.`,
    why: 'Artifact Share requires a managed entry, valid ownership metadata, regular owned files, and no unowned path collisions.',
    hint: 'Inspect the skill folder and repair invalid metadata or unsafe paths before reinstalling. Use ai-tools install --tool <tool> --force only to take over bundled paths; user additions are preserved.',
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'ask_human' },
    details: { path },
  })
}

export function unknownCommandError(command: string): CliError {
  return cliError({
    code: 'unknown_command',
    message: `Unknown command: ${command}`,
    why: 'The command is not part of Artifact Share CLI.',
    hint: `Run ${CLI_INVOCATION} --help.`,
    agentRecoverable: true,
    requiresHuman: false,
    recovery: {
      kind: 'run_command',
      command: `${CLI_INVOCATION} --help`,
    },
  })
}

export function normalizeApiCode(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function uploadBlockedHint(code: string | null): string {
  if (code === 'self-upload-disabled') {
    return 'Sign in with Google or Microsoft on the Artifact Share website, then retry share.'
  }
  return 'Resolve the upload issue, then retry share.'
}

export function projectNotFoundByNameError(): CliError {
  return cliError({
    code: 'project_not_found',
    message: 'The share destination project was not found.',
    why: 'No project in the current workspace matches the given project name exactly.',
    hint: `Run ${PROJECTS_LIST_COMMAND}, then retry with --project-id <id>.`,
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'run_command', command: PROJECTS_LIST_COMMAND },
  })
}

export function projectAmbiguousError(
  candidates: ProjectNameCandidate[],
): CliError {
  return cliError({
    code: 'project_ambiguous',
    message: 'The share destination project is ambiguous.',
    why: 'Multiple projects in the current workspace match the given project name exactly.',
    hint: 'Retry with --project-id <id> from the candidates.',
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'change_input' },
    details: { candidates },
  })
}

export function validationError(
  message: string,
  hint: string,
  code = 'validation_failed',
): CliError {
  return cliError({
    code,
    message,
    why: 'The command input is not valid.',
    hint,
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'change_input' },
  })
}

export function networkError(error: unknown): CliError {
  return cliError({
    code: 'network_failed',
    message: 'Network request failed.',
    why:
      error instanceof Error
        ? error.message
        : 'Artifact Share could not be reached.',
    hint: 'Check the base URL and network connection, then retry.',
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'retry_later' },
  })
}

export function appendOutcomeUnknownError(
  artifactId: string,
  error: unknown,
): CliError {
  return cliError({
    code: 'append_outcome_unknown',
    message: 'The append result is unknown.',
    why:
      error instanceof Error
        ? `The connection ended before confirmation: ${error.message}`
        : 'The connection ended before Artifact Share confirmed whether the append was saved.',
    hint: `Run ${CLI_INVOCATION} artifacts get ${artifactId} --json before retrying append. Inspect the source end for Markdown; for HTML, inspect immediately before the selected closing body tag, or the source end when that tag is absent.`,
    agentRecoverable: true,
    requiresHuman: false,
    recovery: {
      kind: 'run_command',
      command: `${CLI_INVOCATION} artifacts get ${artifactId} --json`,
    },
  })
}

export function unexpectedError(error: unknown): CliError {
  return cliError({
    code: 'unexpected_error',
    message: 'Unexpected error.',
    why: error instanceof Error ? error.message : String(error),
    hint: 'Retry with --json and report the error if it repeats.',
    agentRecoverable: false,
    requiresHuman: true,
    recovery: { kind: 'report_issue' },
  })
}

const SKILL_API_ERRORS = new Map<string, CliErrorArgs>([
  [
    'skill-link-unavailable',
    {
      code: 'validation_failed',
      message: 'A skill cannot be shared by link.',
      why: 'Skills are shared with a project, the workspace, or people by name, never by link.',
      hint: 'Retry with --visibility private, project, or workspace, or share it with people by name with --grant-email.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill-source-invalid',
    {
      code: 'skill_source_invalid',
      message: 'Artifact Share cannot publish a skill from that GitHub folder.',
      why: 'The source is not a folder of a GitHub repository, or the repository has no such branch, tag, commit, or folder, or the folder is too large.',
      hint: 'Pass github:owner/repo/path[@ref] or the folder’s https://github.com/owner/repo/tree/ref/path URL; the error message says which part is wrong.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill-source-unavailable',
    {
      code: 'skill_source_unavailable',
      message: 'GitHub did not answer for that repository.',
      why: 'GitHub did not serve the repository: it may be private, renamed, or deleted. Artifact Share reads a private repository only through a GitHub App installation linked to the workspace.',
      hint: 'Check the repository name, ask a workspace admin to link the Artifact Share GitHub App for the repository owner, or publish the folder from this machine with skill publish <folder>.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill_write_forbidden',
    {
      code: 'skill_write_forbidden',
      message:
        "Only the skill's owner, its maintainers, and workspace admins can change this skill.",
      why: 'You can open this skill, but you are not its owner, one of its maintainers, or an admin of its workspace. Seeing a skill does not let you change it.',
      hint: 'Run skill maintainers list <skill> to see who can update it, and ask the owner to add you with skill maintainers add, or run skill publish <folder> without --to to publish your own skill.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    },
  ],
  [
    'skill_maintainer_not_found',
    {
      code: 'skill_maintainer_not_found',
      message:
        "No active member or bot of the skill's workspace has that email or user ID.",
      why: "Maintainers are active members or bots of the skill's workspace.",
      hint: 'Check the email or user ID, or ask a workspace admin to invite the person first.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill_recipient_not_found',
    {
      code: 'skill_recipient_not_found',
      message:
        "No active member or running bot of the skill's workspace has that email or user ID.",
      why: "A skill's owner is an active member or a running bot of the skill's workspace.",
      hint: 'Check the email or user ID, or ask a workspace admin to invite the person first.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill_recipient_cannot_open',
    {
      code: 'skill_recipient_cannot_open',
      message: 'That person cannot open this skill.',
      why: 'The new owner must be able to open the skill.',
      hint: 'Share the skill with them, for example with the whole workspace, then transfer it again.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    },
  ],
  [
    'skill_recipient_needs_project',
    {
      code: 'skill_recipient_needs_project',
      message: 'A bot owns skills only in projects.',
      why: 'The skill is kept only for its owner, and a bot has no space of its own to keep it in.',
      hint: 'Move the skill into a project, or transfer it to a person.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    },
  ],
  [
    'skill_version_not_found',
    {
      code: 'skill_version_not_found',
      message: 'This skill has no version with that number.',
      why: 'The number is higher than the newest version, or version retention removed that version.',
      hint: 'Run skill get <skill> --json to see the current version number, then pass a number that still exists.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill_name_taken',
    {
      code: 'skill_name_taken',
      message: 'You already have a skill with this name there.',
      why: 'A copy keeps the name in its SKILL.md, and one place cannot hold two skills of the same name. details.skill is the skill that has the name.',
      hint: 'Open details.skill and delete it if you no longer need it, or copy into a project with --project <id|name>.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    },
  ],
  [
    'skill_maintainer_cannot_open',
    {
      code: 'skill_maintainer_cannot_open',
      message: 'That person cannot open this skill.',
      why: 'A maintainer must be able to open the skill.',
      hint: 'Share the skill with them, for example with the whole workspace, then add them again.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    },
  ],
  [
    'skill-not-approved',
    {
      code: 'skill_not_approved',
      message:
        "This skill's scripts run only in the workspace that published it.",
      why: 'The skill comes from another workspace, so its scripts are not approved here.',
      hint: 'Continue without the script, or ask a workspace admin to publish the skill in your workspace.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill-file-not-found',
    {
      code: 'skill_file_not_found',
      message: 'This version of the skill has no file at that path.',
      why: 'The path is not one of the files skill get lists for this version.',
      hint: 'Run skill get --json and pass a path from data.files.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill-file-hash-mismatch',
    {
      code: 'skill_hash_mismatch',
      message:
        'The skill file does not match the hash recorded for its version.',
      why: 'The stored bytes differ from the version that was published.',
      hint: 'Do not use this file. Report the skill and its version to a workspace admin.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'report_issue' },
    },
  ],
  [
    'skill-not-in-workspace',
    {
      code: 'skill_not_in_workspace',
      message: 'A default skill must be a skill of this workspace.',
      why: 'The skill was published in another workspace.',
      hint: 'Pick a skill published in this workspace.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill-not-shared-with-project',
    {
      code: 'skill_not_shared_with_project',
      message: "The project's members cannot open this skill.",
      why: "A project's default skill must be one its members can open, and this one is neither in the project nor shared with the workspace.",
      hint: 'Publish the skill into the project with skill publish --project <project>, or share it with the workspace, then set the default again.',
      agentRecoverable: true,
      requiresHuman: false,
      recovery: { kind: 'change_input' },
    },
  ],
  [
    'skill-not-shared-with-workspace',
    {
      code: 'skill_not_shared_with_workspace',
      message:
        'Everyone in the workspace must be able to open its default skill.',
      why: "The workspace's default skill is read by every member's agents, and this one is not shared with the whole workspace.",
      hint: 'Share the skill with the workspace, then set the default again.',
      agentRecoverable: false,
      requiresHuman: true,
      recovery: { kind: 'ask_human' },
    },
  ],
])

export function skillNotApprovedError(): CliError {
  return cliError(SKILL_API_ERRORS.get('skill-not-approved')!)
}

export function skillHashMismatchError(path: string): CliError {
  return cliError({
    ...SKILL_API_ERRORS.get('skill-file-hash-mismatch')!,
    details: { path },
  })
}

export function noDefaultSkillError(): CliError {
  return cliError({
    code: 'no_default_skill',
    message: 'There is no skill to follow here.',
    why: 'The project has no default skill, and neither do you.',
    hint: 'Pass a skill ID, or write without a skill.',
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'change_input' },
  })
}

export function skillCacheError(error: unknown): CliError {
  return cliError({
    code: 'skill_cache_failed',
    message: 'Could not write the skill to its local folder.',
    why: error instanceof Error ? error.message : String(error),
    hint: 'Check that the Artifact Share config folder is writable and has space, then retry.',
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'retry_later' },
  })
}

export function cliError(args: CliErrorArgs): CliError {
  return {
    code: args.code,
    message: args.message,
    why: args.why,
    hint: args.hint,
    agent_recoverable: args.agentRecoverable,
    requires_human: args.requiresHuman,
    recovery: args.recovery,
    ...(args.details ? { details: args.details } : {}),
  }
}

export function invalidExpectedVersion(value: unknown): CliError | null {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return null
  return validationError(
    '--expected-version requires a version id, not a version number.',
    'Use data.version.id from the previous share or update output. For a single-file artifact, artifacts get <target> --json returns data.version_id.',
    'invalid_expected_version',
  )
}

export function unknownOptionError(
  option: string,
  accepted: string[],
): CliError {
  const distance = (left: string, right: string): number => {
    let row = Array.from({ length: right.length + 1 }, (_, index) => index)
    for (let i = 0; i < left.length; i += 1) {
      const next = [i + 1]
      for (let j = 0; j < right.length; j += 1) {
        next.push(
          Math.min(
            next[j]! + 1,
            row[j + 1]! + 1,
            row[j]! + (left[i] === right[j] ? 0 : 1),
          ),
        )
      }
      row = next
    }
    return row[right.length]!
  }
  const closest =
    option.length <= 80
      ? accepted
          .filter((name) => name.startsWith('--'))
          .sort()
          .map((name) => ({ name, distance: distance(option, name) }))
          .sort((a, b) => a.distance - b.distance)[0]
      : undefined
  const suggestion = closest && closest.distance <= 2 ? closest.name : undefined
  return cliError({
    code: 'unknown_option',
    message: `Unknown option: ${option}`,
    why: 'This command does not define that option.',
    hint: suggestion
      ? `Did you mean ${suggestion}? Check this command with --help.`
      : 'Check this command with --help and remove or correct the option.',
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'change_input' },
    details: { option },
  })
}
