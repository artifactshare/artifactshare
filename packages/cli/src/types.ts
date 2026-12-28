import type { LocalImages } from './markdown-images.js'
import type { FormData, RequestInit } from 'undici'
import type {
  ArtifactReadResponse,
  DoctorAuthority,
  SkillCheck,
  UploadArtifactKind,
} from '@artifactshare/contract'

export type CliOptions = {
  agent?: string
  description?: string
  allowPlaintextTokenStore?: boolean
  baseUrl?: string
  body?: string
  dryRun?: boolean
  label?: string
  expectedVersion?: string
  force?: boolean
  grantEmail?: string | string[]
  help?: boolean
  home?: boolean
  include?: string | string[]
  insecureLocalhost?: boolean
  json?: boolean
  key?: string | true
  linkExpiresAt?: string
  noLinkExpiry?: boolean
  retainVersions?: string
  noSlackNotify?: boolean
  note?: string
  artifactVersion?: string
  offset?: string
  output?: string
  profile?: string
  preset?: string
  project?: string
  projectId?: string
  cursor?: string
  q?: string
  ownerUserIds?: string[]
  dateField?: string
  days?: string
  from?: string
  to?: string
  query?: string
  quote?: string
  quoteAfter?: string
  quoteBefore?: string
  before?: string
  limit?: string
  aroundMessageId?: string
  replyTo?: string
  messageId?: string
  name?: string
  revokeEmail?: string | string[]
  scope?: string
  threadId?: string
  title?: string
  token?: string
  tool?: string | string[]
  addEmail?: string | string[]
  archive?: boolean
  removeEmail?: string | string[]
  unarchive?: boolean
  visibility?: string
  [key: string]: boolean | string | string[] | undefined
  noOpen?: boolean
  noKeep?: boolean
  session?: string
  stdin?: boolean
  thread?: string
  wait?: string
}

export type ParsedArgs = {
  command: CliCommand | undefined
  options: CliOptions
  positionals: string[]
}

export type CliCommand =
  | 'append'
  | 'preview'
  | 'preview start'
  | 'preview next'
  | 'preview done'
  | 'preview reply'
  | 'preview history'
  | 'preview stop'
  | 'login'
  | 'logout'
  | 'share'
  | 'open'
  | 'update'
  | 'edit'
  | 'delete'
  | 'resolve'
  | 'download'
  | 'artifacts'
  | 'artifacts list'
  | 'artifacts delete'
  | 'artifacts versions'
  | 'artifacts get'
  | 'comments'
  | 'comments list'
  | 'comments post'
  | 'comments edit'
  | 'comments resolve'
  | 'comments reopen'
  | 'comments delete'
  | 'whoami'
  | 'doctor'
  | 'profiles'
  | 'profiles list'
  | 'profiles use'
  | 'profiles import-token'
  | 'profiles delete'
  | 'projects'
  | 'projects list'
  | 'projects create'
  | 'projects edit'
  | 'skill'
  | 'skill publish'
  | 'skill get'
  | 'skill file'
  | 'skill path'
  | 'skill default'
  | 'skill list'
  | 'skill show'
  | 'skill maintainers'
  | 'skill transfer'
  | 'skill restore'
  | 'skill copy'
  | 'skill init'
  | 'move'
  | 'ai-tools'
  | 'ai-tools install'
  | 'ai-tools ensure'
  | 'ai-tools list'
  | 'ai-tools update'
  | 'ai-tools remove'
  | 'config'
  | 'config get'
  | 'config set'
  | 'config unset'
  | 'init'
  | 'changelog'

export type ChangelogLatestEntry = {
  version: string
  date: string
  body: string
}

export type ChangelogData = {
  version: string
  updates_url: string
  latest: ChangelogLatestEntry | null
}

export type OutputMode = {
  json: boolean
}

type Recovery =
  | { kind: 'ask_human' }
  | { kind: 'change_input' }
  | { kind: 'report_issue' }
  | { kind: 'retry_later' }
  | { kind: 'run_command'; command: string }

export type CliError = {
  code: string
  message: string
  why: string
  hint: string
  agent_recoverable: boolean
  requires_human: boolean
  recovery: Recovery
  details?: Record<string, unknown>
}

export type CliErrorArgs = {
  code: string
  message: string
  why: string
  hint: string
  agentRecoverable: boolean
  requiresHuman: boolean
  recovery: Recovery
  details?: Record<string, unknown>
}

export type ProjectConfig = {
  default_project_id?: string | null
  default_profile?: string | null
  home_audience?: ArtifactVisibility
  default_artifact_visibility?: ArtifactVisibility
  default_project_visibility?: ArtifactVisibility
}

export type ArtifactVisibility = 'workspace' | 'private'
export type HomeAudienceConfigKey =
  | 'home_audience'
  | 'default_artifact_visibility'
type ProjectVisibilityConfigKey = 'default_project_visibility'
export type ConfigKey = HomeAudienceConfigKey | ProjectVisibilityConfigKey

export type VisibilityResolution = {
  value: ArtifactVisibility
  source: 'explicit' | 'repository' | 'user' | 'product_default'
}

export type ConfigMutationData = {
  scope: 'user' | 'repository'
  path: string
} & Partial<Record<ConfigKey, VisibilityResolution>>

type ConfigGetEntry =
  | VisibilityResolution
  | { value: ArtifactVisibility | null; source: 'user' | 'repository' }

export type ConfigGetData = Partial<Record<ConfigKey, ConfigGetEntry>>

export type CredentialSource =
  | 'env'
  | 'token_option'
  | 'profile'
  | 'local_config'
  | 'project_config'
  | 'global_profile'
  | 'none'

export type ProfileCredentialSource = Extract<
  CredentialSource,
  'profile' | 'local_config' | 'project_config' | 'global_profile'
>

export function isProfileCredentialSource(
  source: CredentialSource | undefined,
): source is ProfileCredentialSource {
  return (
    source === 'profile' ||
    source === 'local_config' ||
    source === 'project_config' ||
    source === 'global_profile'
  )
}

export type ConfigValueSource = 'local' | 'project' | 'global' | 'none'

export type TokenStoreKind =
  | 'macos_keychain'
  | 'linux_secret_service'
  | 'windows_credential_manager'
  | 'plaintext_file'

export type ProfileCredentialKind = 'session' | 'api_token'

export type StoredProfileCredential =
  | {
      kind: 'session'
      session_token: string
      refresh_token: string
      expires_at?: string | null
      refresh_credential_expires_at?: string | null
      pending_rotation_id?: string
      device_id?: string
    }
  | {
      kind: 'api_token'
      token: string
    }

export type ProfileConfigEntry = {
  kind?: 'bot'
  base_url?: string
  email?: string | null
  workspace_id?: string | null
  token_store?: TokenStoreKind
  preset?: 'unrestricted' | 'agent' | 'publisher'
  updated_at?: string
}

export type GlobalConfig = {
  default_profile?: string | null
  profiles?: Record<string, ProfileConfigEntry>
  home_audience?: ArtifactVisibility
  default_artifact_visibility?: ArtifactVisibility
  default_project_visibility?: ArtifactVisibility
}

export type Destination =
  | { containerId: string | null; error?: never }
  | { error: CliError; containerId?: never }

export type FetchInit = RequestInit & {
  insecureLocalhost?: boolean
  withoutSkill?: boolean
  followedSkill?: string
}

export type RequestConfig =
  | { init: FetchInit; error?: never }
  | { error: CliError }

export type ApiErrorOptions = {
  linkExpiresAt?: string | undefined
  noLinkExpiry?: boolean | undefined
  botProfile?: boolean | undefined
  operation?: 'append' | 'update' | 'share'
  authenticated?: boolean
  artifactTarget?: boolean
  baseUrl?: string
  credentialSource?: CredentialSource
  profileCredentialKind?: ProfileCredentialKind | undefined
  editSettings?: boolean
  profile?: string | undefined
  projectTarget?: boolean
}

type UploadPayload = {
  form: FormData
  images?: LocalImages
  kind: UploadArtifactKind
}

export type UploadPayloadResult =
  | { payload: UploadPayload; error?: never }
  | { error: CliError; payload?: never }

export type NetworkFailure = {
  networkError: unknown
}

export type ProfilesListEntry = {
  name: string
  base_url: string | null
  email: string | null
  workspace_id: string | null
  token_store: TokenStoreKind | null
  updated_at: string | null
  is_default: boolean
  token_present: boolean
  kind?: 'bot'
}

export type ProfilesListData = {
  default_profile: string | null
  profiles: ProfilesListEntry[]
}

export type ProfilesUseData = {
  default_profile: string
  previous_default: string | null
}

export type ProfilesImportTokenData = {
  profile: string
  token_store: TokenStoreKind
  user: { email: string | null }
  workspace: { id: string | null; hosted_domain: string | null }
  base_url: string
  kind?: 'bot'
}

export type LogoutData = {
  profile: string
  credential_removed: boolean
  token_store: TokenStoreKind | null
}

export type ProfilesDeleteData = {
  profile: string
  credential_removed: boolean
  token_store: TokenStoreKind | null
  profile_deleted: true
  previous_default: string | null
  default_profile: string | null
}

export type ProjectsListEntry = {
  id: string
  name: string | null
  description: string | null
  base_visibility: string | null
  file_count: number | null
  updated_at: string | null
  default_skill?: { id: string; name: string } | null
  is_default: boolean
}

export type ProjectsListData = {
  default_project_id: string | null
  projects: ProjectsListEntry[]
}

export type ProjectsCreateData = {
  project: {
    id: string
    name: string | null
    description: string | null
    base_visibility: string | null
  }
  next_command: string
}

export type ProjectsEditData = {
  project: {
    id: string
    name: string | null
    description: string | null
    base_visibility: string | null
    workspace_default_role?: string | undefined
    file_count: number | null
    archived: boolean
  }
  audience: string[]
}

export type SkillsTargetAction =
  | 'failed'
  | 'installed'
  | 'updated'
  | 'update_recommended'
  | 'unchanged'
  | 'removed'
  | 'not_installed'
  | 'skipped_unmanaged'

type SkillLegacyAction = {
  path: string
  action: 'removed' | 'would_remove' | 'kept_unmanaged' | 'remove_failed'
  hint?: string
}
type SkillTargetIdentity = {
  aliases?: {
    tool: string
    scope: string
    path: string | null
    folder_path: string | null
  }[]
  resolved_folder_path?: string | null
  hint?: string
}
export type SkillFolderDiagnostic = SkillTargetIdentity & {
  folder_path: string | null
  complete: boolean
  current: boolean
  older_version: boolean
  missing_files: string[]
  different_files: string[]
  modified_files: string[]
  user_links?: string[]
  interrupted_update?: boolean
  ownership_manifest: 'valid' | 'absent' | 'invalid'
  legacy_rule?: {
    path: string
    present: boolean
    managed: boolean
    coexistence: boolean
    hint: string | null
  }
}
type SkillsActionTarget = SkillTargetIdentity & {
  folder_path: string
  legacy_rule?: SkillLegacyAction
  tool: string
  scope: string
  path: string
  action: SkillsTargetAction
  code?: string
  update_command?: string
}

export type SkillsActionData = {
  dry_run: boolean
  targets: (
    | SkillsActionTarget
    | (SkillTargetIdentity & {
        tool: string
        scope: string
        path: null
        folder_path: null
        action: 'skipped'
        code: string
        hint?: string
      })
  )[]
}

type SkillAutoUpdateTarget = SkillTargetIdentity & {
  folder_path: string
  legacy_rule?: SkillLegacyAction
  tool: string
  scope: 'user' | 'project'
  path: string
  action: 'updated' | 'update_recommended'
  installed_version: number | null
  bundled_version: number
  update_command?: string
  hint?: string
}

export type SkillAutoUpdateData = {
  targets: SkillAutoUpdateTarget[]
}

export type OpenData = {
  skills: SkillsActionData
  open:
    | { kind: 'read'; artifact: ArtifactReadResponse }
    | { kind: 'download_required'; next_command: string }
}

type SkillsListTarget = SkillFolderDiagnostic & {
  tool: string
  scope: string
  path: string | null
  available?: boolean
  code?: string
  hint?: string
  detected: boolean
  installed: boolean
  managed: boolean
  installed_version: number | null
  update_available: boolean
}

export type SkillsListData = {
  bundled_version: number
  targets: SkillsListTarget[]
}

export type InitConfigData = {
  mode: 'config'
  path: string
  written: boolean
  config: {
    default_profile: string | null
    default_project_id: string | null
  }
  read_path?: string
  git_exclude_applied?: boolean
  git_exclude_warning?: string
}

export type InitNextStep = {
  id: 'login' | 'share'
  title: string
  command: string
  done?: boolean
  requires_browser_approval?: boolean
  awaits_user_action?: boolean
}

export type InitOnboardingData = {
  mode: 'onboarding'
  skills: SkillsActionData
  signed_in: boolean
  next_steps: InitNextStep[]
}

export type DoctorConfigFileData = {
  present: boolean
  path: string | null
  default_profile: string | null
  default_project_id: string | null
  code?: string
  hint?: string
}

export type DoctorConfigEffectiveData = {
  default_profile: string | null
  default_profile_source: ConfigValueSource
  default_profile_path: string | null
  default_project_id: string | null
  default_project_id_source: ConfigValueSource
  default_project_id_path: string | null
}

export type DoctorConfigData = {
  local: DoctorConfigFileData
  project: DoctorConfigFileData
  global: {
    present: boolean
    default_profile: string | null
    profile_count: number
  }
  effective: DoctorConfigEffectiveData
}

type DoctorSkillsTarget = SkillFolderDiagnostic & {
  tool: string
  scope: string
  path: string | null
  available?: boolean
  code?: string
  hint?: string
  installed: boolean
  managed: boolean
  installed_version: number | null
  update_available: boolean
  update_command: string | null
}

export type DoctorSkillsData = {
  bundled_version: number
  update_available: boolean
  update_command: string | null
  targets: DoctorSkillsTarget[]
}

export type AuthRecoveryData = {
  login_command: string
  agent_login_command: string
  token_url: string
  env_var: string
  token_option: string
}

export type PendingDeviceAuth = {
  base_url: string
  profile: string
  preset?: 'unrestricted' | 'agent' | 'publisher'
  device_code: string
  verification_uri: string
  verification_uri_complete: string | null
  user_code: string
  expires_at: string
  interval_seconds: number
  created_at: string
}

export type DeviceAuthErrorDetails = {
  profile: string
  verification_uri: string
  verification_uri_complete: string | null
  user_code: string
  expires_at: string
  interval_seconds: number
  instruction: string
  retry_hint: string
}

export type DoctorData = {
  workspace?: import('@artifactshare/contract').CliWorkspace
  next_command: string | null
  base_url: string
  token_store: {
    config_home: string | null
    native_store: Exclude<TokenStoreKind, 'plaintext_file'> | 'none'
    plaintext_credentials: number
    plaintext_protection: 'mode_0600' | 'unavailable'
  }
  config: DoctorConfigData
  skills: DoctorSkillsData
  auth: {
    credential_source: CredentialSource
    profile?: string
    profile_kind?: 'bot'
    token_present: boolean
    ok: boolean
    code?: string
    hint?: string
    email?: string | null
    recovery?: AuthRecoveryData
    authority?: DoctorAuthority
  }
  destination:
    | { ok: false; code: string; hint: string }
    | {
        ok: true
        type: 'project' | 'home'
        project_id: string | null
        approved_project_id?: string
        approved_project_ids?: string[]
        code?: string
        hint?: string
      }
  network: {
    ok: boolean
    code?: string
    hint?: string
  }
  upload: {
    ok: boolean
    checked: boolean
    code?: string | null
    hint?: string
  }
}

export type CommentsListData = {
  artifact_id: string
  share_url: string | null
  comments: unknown[]
  has_more: boolean
}

export type CommentsPostData = {
  artifact_id: string
  share_url: string | null
  thread_id: string
  reply: boolean
  thread: unknown
  changed_message?: unknown
  refresh_required?: unknown
}

export type CommentsActionData = {
  artifact_id: string
  share_url: string | null
  thread_id: string
  thread: unknown
  changed_message?: unknown
  refresh_required?: unknown
}

export type CommentsDeleteData = {
  artifact_id: string
  share_url: string | null
  thread_id: string
  deleted: true
  deleted_message_id?: unknown
  refresh_required?: unknown
  thread_deleted: boolean
  thread?: unknown
}

export type ShareWarning = {
  code: 'slack_reauthorization_required'
  message: string
}

type ShareDestination =
  | { type: 'project'; project_id: string }
  | { type: 'home' }

export type MissingImageReason =
  | 'not_found'
  | 'not_allowed'
  | 'unsupported_type'
  | 'too_large'
  | 'too_many'
  | 'unreadable'
  | 'not_sent'

export type MissingImage = { path: string; reason: MissingImageReason }

type UploadedImages = { sent: string[]; missing: MissingImage[] }

export type ShareData = {
  artifact: { id: string | null; url: string | null; kind: string | null }
  version: { id: string | null }
  result: { created: boolean }
  key?: string
  destination: ShareDestination
  share: {
    visibility: string
    visibility_source?: 'product_default_private'
    visibility_hint?: string
    grant_emails: string[]
    link_expires_at: string | null
  }
  warnings?: ShareWarning[]
  images?: UploadedImages
  skill_check?: SkillCheck
}

export type UpdateData = {
  artifact: { id: string; url: string | null; kind: UploadArtifactKind }
  version: { number?: number; id: string | null; label: string | null }
  result: { updated: true }
  images?: UploadedImages
  skill_check?: SkillCheck
}

export type AppendData = {
  artifact: { id: string; url: string; kind: UploadArtifactKind | undefined }
  version: { id: string | undefined }
  result: { appended: true }
  images?: UploadedImages
  skill_check?: SkillCheck
}

export type WhoamiRenewal =
  | { renewal: { kind: 'none' } }
  | {
      session_expires_at: string | null
      refresh_credential_expires_at: string | null
      renewal: {
        kind: 'automatic'
        trigger: 'session_unauthorized_once'
        recovery?: 'admin_reissue'
      }
    }

export type DownloadArtifactData = {
  backup_paths: string[]
  artifact: { id: string; url: string; kind: UploadArtifactKind }
  version: { id: string }
  destination: { path: string }
  files: { count: number; total_size_bytes: number }
}

export type DownloadProjectArtifact = {
  id: string
  title: string
  owner_email?: string
  updated_at: string
  share_url: string
  version_id?: string
  status: 'ok' | 'unchanged' | 'skipped' | 'failed'
  path?: string
  reason?: string
}

export type DownloadProjectData = {
  project_id: string
  backup_paths: string[]
  ok: number
  unchanged: number
  skipped: number
  failed: number
  failures: { id: string; reason: string | undefined }[]
  artifacts: DownloadProjectArtifact[]
}
