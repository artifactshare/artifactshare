import { z } from 'zod'

/**
 * The CLI routes are intentionally unversioned in their URLs. This number
 * identifies the wire-contract snapshot exported by this package; it is not a
 * new URL prefix and must not be used to invent another endpoint.
 */
export const CLI_API_CONTRACT_VERSION = 1 as const
export const CLI_API_VERSION = CLI_API_CONTRACT_VERSION
export const CLI_API_BASE_PATH = '/api/cli' as const
export const CLI_DEVICE_CLIENT_ID = 'artifactshare-cli' as const
export const CLI_INVOCATION = 'npx --yes @artifactshare/cli' as const

export const ARTIFACT_KEY_MAX_LENGTH = 128 as const
export const REFRESH_CREDENTIAL_TTL_DAYS = 180 as const

const stringId = z.string().min(1)
const artifactIdPattern = /^[a-z0-9]{10}$/
export const ArtifactIdSchema = z.string().regex(artifactIdPattern)
export const isArtifactId = (value: unknown): value is string =>
  typeof value === 'string' && artifactIdPattern.test(value)
const timestamp = z.string().min(1)
const url = z.string().url()
const nullableTimestamp = timestamp.nullable()

export const ArtifactKindSchema = z.enum([
  'markdown_page',
  'html_page',
  'static_site',
  'spa',
  'workspace_app',
  'pdf',
  'video',
  'skill',
])
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>

export const UploadArtifactKindSchema = z.enum([
  'markdown_page',
  'html_page',
  'static_site',
  'pdf',
  'video',
])
export type UploadArtifactKind = z.infer<typeof UploadArtifactKindSchema>

export const VisibilitySchema = z.enum([
  'private',
  'workspace',
  'project',
  'link',
])
export type Visibility = z.infer<typeof VisibilitySchema>

export const ProjectBaseVisibilitySchema = z.enum(['workspace', 'private'])
export type ProjectBaseVisibility = z.infer<typeof ProjectBaseVisibilitySchema>

export const ProjectWorkspaceDefaultRoleSchema = z.enum([
  'viewer',
  'contributor',
])

export const ApiErrorCodeSchema = z.enum([
  'access-changed',
  'access-request-unavailable',
  'appeal-cooldown',
  'bot-artifact-grant-unsupported',
  'bot-grant-role-invalid',
  'bot-grant-workspace-invalid',
  'bot-home-unavailable',
  'bot-stopped-grant-rejected',
  'bot-token-not-imported',
  'closed-thread',
  'commit-failed',
  'conflict',
  'contributor-limit-exceeded',
  'cooldown',
  'copy-forbidden',
  'delete-failed',
  'duplicate-path',
  'email-unverified',
  'expected-version-required',
  'feature-disabled',
  'file-too-large',
  'forbidden',
  'grant-target-invalid',
  'id-exhausted',
  'invalid-action',
  'invalid-appeal',
  'invalid-artifact-kind',
  'invalid-comment',
  'invalid-comment-anchor',
  'invalid-comment-body',
  'invalid-container',
  'invalid-cursor',
  'invalid-destination',
  'invalid-form-data',
  'invalid-grants',
  'invalid-include',
  'invalid-key',
  'invalid-limit',
  'invalid-lookup-body',
  'invalid-offset',
  'invalid-page',
  'invalid-patch',
  'invalid-path',
  'invalid-query',
  'invalid-request',
  'invalid-save-body',
  'invalid-skill',
  'invalid-suggestion-body',
  'invalid-title-override',
  'invalid-user-code',
  'invalid-version-id',
  'invalid-visibility',
  'key-conflict',
  'key-kind-mismatch',
  'key-target-moved',
  'key-visibility-mismatch',
  'link-expiry-invalid',
  'link-publish-rate-limited',
  'link-sharing-disabled',
  'location-changed',
  'maintenance',
  'message-not-found',
  'method-not-allowed',
  'missing-entrypoint',
  'missing-file',
  'non-html-source',
  'not-empty',
  'not-found',
  'not-suspended',
  'path-too-deep',
  'path-too-long',
  'project-archived',
  'project-has-agent-credentials',
  'project-limit-reached',
  'project-name-conflict',
  'quota-exceeded',
  'quote-not-found',
  'quote-on-reply',
  'quote-unsupported',
  'rate-limited',
  'removed-endpoint',
  'requester-email-unverified',
  'scope-denied',
  'search_capacity_exceeded',
  'search_daily_limit_exceeded',
  'self-upload-disabled',
  'service-error',
  'service-unavailable',
  'skill-file-hash-mismatch',
  'skill-file-not-found',
  'skill-not-approved',
  'skill-not-in-workspace',
  'skill-not-shared-with-project',
  'skill-not-shared-with-workspace',
  'skill-has-no-source',
  'skill-link-unavailable',
  'skill-source-invalid',
  'skill-source-unavailable',
  'skill_maintainer_cannot_open',
  'skill_maintainer_not_found',
  'skill_name_taken',
  'skill_recipient_cannot_open',
  'skill_recipient_needs_project',
  'skill_recipient_not_found',
  'skill_version_not_found',
  'skill_write_forbidden',
  'source-unavailable',
  'storage-failed',
  'suggestions-unavailable',
  'thread-capacity',
  'thread-not-found',
  'thread-resolved',
  'title-too-long',
  'too-large',
  'too-many-files',
  'too-many-grants',
  'too-many-parts',
  'unauthorized',
  'unexpected',
  'unknown-artifact-kind',
  'unknown-purpose',
  'unsafe-export-asset',
  'unsupported-kind',
  'unsupported-type',
  'validation-failed',
  'validation_failed',
  'version-removed',
  'version_conflict',
  'workspace-access-revoked',
  'workspace-missing',
  'workspace-unavailable',
])
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>
export const API_ERROR_CODES = ApiErrorCodeSchema.options
export const asApiErrorCode = (value: unknown): ApiErrorCode | null => {
  const parsed = ApiErrorCodeSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export const ApiErrorSchema = z.object({
  retry_at: z.string().datetime().optional(),
  code: ApiErrorCodeSchema,
  message: z.string().min(1),
  details: z.record(z.string(), z.unknown()).optional(),
  why: z.string().optional(),
  hint: z.string().optional(),
  recovery: z
    .object({
      kind: stringId,
      command: z.string().optional(),
    })
    .optional(),
})
export type ApiError = z.infer<typeof ApiErrorSchema>

export const ApiErrorResponseSchema = z.object({ error: ApiErrorSchema })
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>

/** OAuth device endpoints use the RFC 8628 string error envelope. */
export const OAuthErrorResponseSchema = z.object({
  error: stringId,
  error_description: z.string().optional(),
})
export type OAuthErrorResponse = z.infer<typeof OAuthErrorResponseSchema>

export const CliScopeDeniedResponseSchema = z.object({
  error: ApiErrorSchema,
  agent_recoverable: z.boolean(),
  requires_human: z.boolean(),
})
export type CliScopeDeniedResponse = z.infer<
  typeof CliScopeDeniedResponseSchema
>

export const ArtifactIdParamsSchema = z.object({ id: stringId })
export type ArtifactIdParams = z.infer<typeof ArtifactIdParamsSchema>

export const DownloadFileParamsSchema = z.object({
  id: stringId,
  '*': stringId,
})
export type DownloadFileParams = z.infer<typeof DownloadFileParamsSchema>

export const ProjectIdParamsSchema = z.object({ id: stringId })
export type ProjectIdParams = z.infer<typeof ProjectIdParamsSchema>

export const CliAuthRefreshRequestSchema = z.object({
  refresh_token: z.string().min(1).max(256),
  /** Optional for CLIs released before refresh-credential rotation. */
  rotation_request_id: z.string().min(1).max(128).optional(),
})
export type CliAuthRefreshRequest = z.infer<typeof CliAuthRefreshRequestSchema>

export const LegacyCliAuthRefreshRequestSchema = z.object({
  refresh_token: z.string().min(1).max(256),
})
export type LegacyCliAuthRefreshRequest = z.infer<
  typeof LegacyCliAuthRefreshRequestSchema
>

export const LegacyCliAuthRefreshResponseSchema = z.object({
  access_token: stringId,
  token_type: z.string().min(1),
  expires_at: timestamp,
})
export type LegacyCliAuthRefreshResponse = z.infer<
  typeof LegacyCliAuthRefreshResponseSchema
>

export const RotatingCliAuthRefreshResponseSchema = z.object({
  access_token: stringId,
  token_type: z.string().min(1),
  expires_at: timestamp,
  refresh_token: stringId,
  refresh_token_expires_at: timestamp,
})
export type RotatingCliAuthRefreshResponse = z.infer<
  typeof RotatingCliAuthRefreshResponseSchema
>

/**
 * New servers return rotating credentials. The legacy response remains a
 * valid read shape so a client can talk to a server during a rolling update.
 */
export const CliAuthRefreshResponseSchema = z.union([
  RotatingCliAuthRefreshResponseSchema,
  LegacyCliAuthRefreshResponseSchema,
])
export type CliAuthRefreshResponse = z.infer<
  typeof CliAuthRefreshResponseSchema
>

export const CliAuthRefreshCredentialsRequestSchema = z.object({
  device_name: z.string().max(100).nullable().optional(),
  device_id: z.string().max(100).nullable().optional(),
})
export type CliAuthRefreshCredentialsRequest = z.infer<
  typeof CliAuthRefreshCredentialsRequestSchema
>

export const CliAuthRefreshCredentialsResponseSchema = z.object({
  refresh_token: stringId,
  refresh_token_expires_at: timestamp,
})
export type CliAuthRefreshCredentialsResponse = z.infer<
  typeof CliAuthRefreshCredentialsResponseSchema
>

export const CliAuthRevokeRequestSchema = z.object({
  refresh_token: z.string().min(1).max(256),
})
export type CliAuthRevokeRequest = z.infer<typeof CliAuthRevokeRequestSchema>

export const CliAuthRevokeResponseSchema = z.object({
  revoked: z.literal(true),
})
export type CliAuthRevokeResponse = z.infer<typeof CliAuthRevokeResponseSchema>

export const DeviceAuthorizationPresetSchema = z.enum([
  'unrestricted',
  'agent',
  'publisher',
])
export type DeviceAuthorizationPreset = z.infer<
  typeof DeviceAuthorizationPresetSchema
>

export const PublisherClientNameSchema = z
  .string()
  .transform((value) => value.trim().normalize('NFC'))
  .refine(
    (value) =>
      Array.from(value).length >= 1 &&
      Array.from(value).length <= 100 &&
      /^[\p{L}\p{M}\p{N} ._()-]+$/u.test(value) &&
      !/\p{Default_Ignorable_Code_Point}/u.test(value) &&
      /[\p{L}\p{N}._()-]/u.test(value),
    'Use 1–100 letters, marks, numbers, spaces, or ._-()',
  )

export const DeviceCodeRequestSchema = z
  .object({
    client_id: z.literal(CLI_DEVICE_CLIENT_ID),
    // The default Better Auth flow permits the field to be omitted. The CLI
    // always sends it, while older clients may rely on the default flow.
    preset: DeviceAuthorizationPresetSchema.optional(),
    device_name: z.string().nullable().optional(),
    project_selector: z
      .string()
      .refine((value) => {
        const size = Array.from(value.trim()).length
        return size >= 1 && size <= 120
      }, 'project_selector must contain 1 to 120 Unicode code points after trimming')
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.preset === 'publisher') {
      const name = PublisherClientNameSchema.safeParse(value.device_name)
      if (!name.success)
        context.addIssue({
          code: 'custom',
          path: ['device_name'],
          message: 'A valid publisher client name is required',
        })
      else value.device_name = name.data
    } else if (value.device_name != null && value.device_name.length > 100) {
      context.addIssue({
        code: 'custom',
        path: ['device_name'],
        message: 'device_name must contain at most 100 characters',
      })
    }
    if (value.preset !== 'agent' && value.project_selector !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['project_selector'],
        message: 'project_selector requires the agent preset',
      })
    }
  })
export type DeviceCodeRequest = z.infer<typeof DeviceCodeRequestSchema>

export const DeviceCodeResponseSchema = z.object({
  device_code: stringId,
  user_code: stringId,
  verification_uri: url,
  /** Older auth responses may omit this convenience URL or return null. */
  verification_uri_complete: url.nullable().optional(),
  expires_in: z.number().int().nonnegative(),
  interval: z.number().int().nonnegative(),
})
export type DeviceCodeResponse = z.infer<typeof DeviceCodeResponseSchema>

export const DeviceTokenRequestSchema = z.object({
  grant_type: z.literal('urn:ietf:params:oauth:grant-type:device_code'),
  device_code: stringId,
  client_id: z.literal(CLI_DEVICE_CLIENT_ID),
})
export type DeviceTokenRequest = z.infer<typeof DeviceTokenRequestSchema>

export const DeviceTokenResponseSchema = z.object({
  access_token: stringId,
  token_type: z
    .string()
    .min(1)
    .refine((value) => value.toLowerCase() === 'bearer', {
      message: 'token_type must be Bearer',
    }),
  expires_in: z.number().int().nonnegative().optional(),
})
export type DeviceTokenResponse = z.infer<typeof DeviceTokenResponseSchema>

export const PublisherApprovalChoiceSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('create-new') }).strict(),
  z
    .object({ mode: z.literal('continue-existing'), client_id: stringId })
    .strict(),
])

export const DeviceApproveRequestSchema = z.object({
  publisher: PublisherApprovalChoiceSchema.optional(),
  userCode: stringId,
  project_id: stringId.optional(),
})
export type DeviceApproveRequest = z.infer<typeof DeviceApproveRequestSchema>

/** Verification uses GET /api/auth/device, with a snake_case query key. */
export const DeviceVerifyQuerySchema = z.object({ user_code: stringId })
export type DeviceVerifyQuery = z.infer<typeof DeviceVerifyQuerySchema>

/** Only the optional status read by the browser adapter is described here. */
export const DeviceVerifyResponseSchema = z.object({
  status: z.string().optional(),
})
export type DeviceVerifyResponse = z.infer<typeof DeviceVerifyResponseSchema>

export const DeviceDenyRequestSchema = z.object({ userCode: stringId })
export type DeviceDenyRequest = z.infer<typeof DeviceDenyRequestSchema>

export const DeviceApprovalQuerySchema = z.object({ user_code: stringId })
export type DeviceApprovalQuery = z.infer<typeof DeviceApprovalQuerySchema>

export const FixedAgentApprovalProjectSchema = z.object({
  id: stringId,
  name: z.string(),
  baseVisibility: ProjectBaseVisibilitySchema,
  updatedAt: timestamp,
})
export type FixedAgentApprovalProject = z.infer<
  typeof FixedAgentApprovalProjectSchema
>

export const AgentApprovalSchema = z.object({
  preset: z.literal('agent'),
  deviceName: z.string().nullable(),
  projectSelector: z.string().nullable(),
  fixedProject: FixedAgentApprovalProjectSchema.nullable(),
  fixedProjectError: z.boolean(),
})
export type AgentApproval = z.infer<typeof AgentApprovalSchema>

export const PublisherApprovalSchema = z.object({
  preset: z.literal('publisher'),
  requestedName: PublisherClientNameSchema,
  clients: z.array(z.object({ id: stringId, name: PublisherClientNameSchema })),
})
export type PublisherApproval = z.infer<typeof PublisherApprovalSchema>

export const DeviceApprovalResponseSchema = z.object({
  publisherApproval: PublisherApprovalSchema.nullable().optional(),
  agentApproval: AgentApprovalSchema.nullable(),
})
export type DeviceApprovalResponse = z.infer<
  typeof DeviceApprovalResponseSchema
>

export const CliUserSchema = z.object({
  id: stringId,
  email: z.string(),
})
export type CliUser = z.infer<typeof CliUserSchema>

export const CliWorkspaceSchema = z.object({
  id: stringId,
  hosted_domain: z.string().nullable(),
  visibility_available: z.boolean().optional(),
})
export type CliWorkspace = z.infer<typeof CliWorkspaceSchema>

export const DoctorAuthoritySchema = z
  .object({
    preset: DeviceAuthorizationPresetSchema,
    project_id: stringId.nullable(),
    approved_project_ids: z.array(stringId).optional(),
    publishable_project_ids: z.array(stringId).optional(),
    publisher_client_id: stringId.optional(),
    publisher_client_name: PublisherClientNameSchema.optional(),
  })
  .superRefine((value, context) => {
    if (
      value.preset === 'publisher' &&
      (value.project_id !== null ||
        !value.publisher_client_id ||
        !value.publisher_client_name)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Publisher diagnostics require a client and no project',
      })
    }
    if (
      value.preset !== 'publisher' &&
      (value.publisher_client_id !== undefined ||
        value.publisher_client_name !== undefined)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Client attribution requires the publisher preset',
      })
    }
  })
export type DoctorAuthority = z.infer<typeof DoctorAuthoritySchema>

export const CliWhoamiResponseSchema = z.object({
  user: CliUserSchema,
  workspace: CliWorkspaceSchema,
  auth: z
    .object({
      kind: z.literal('bearer_or_session'),
      authority: DoctorAuthoritySchema.optional(),
    })
    .optional(),
})
export type CliWhoamiResponse = z.infer<typeof CliWhoamiResponseSchema>

export const DoctorUploadSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    code: stringId,
    message: z.string(),
  }),
])
export type DoctorUpload = z.infer<typeof DoctorUploadSchema>

export const CliDoctorResponseSchema = z.object({
  user: CliUserSchema.extend({ id: stringId.optional() }),
  workspace: CliWorkspaceSchema.optional(),
  auth: z.object({
    kind: z.literal('bearer_or_session').optional(),
    ok: z.literal(true),
    authority: DoctorAuthoritySchema.optional(),
  }),
  upload: DoctorUploadSchema,
})
export type CliDoctorResponse = z.infer<typeof CliDoctorResponseSchema>

/** Query parameters used by the multipart upload endpoint. */
export const ArtifactUploadQuerySchema = z.object({
  publish_key: z.string().optional(),
  // Explicit visibility assertion for keyed resends; never changes audience.
  key_visibility: VisibilitySchema.optional(),
  expected_version: z.string().optional(),
  artifact_kind: z.literal('static_site').optional(),
  container_id: z.string().optional(),
})
export type ArtifactUploadQuery = z.infer<typeof ArtifactUploadQuerySchema>

export const VERSION_LABEL_MAX_CODE_POINTS = 80

export const VersionLabelSchema = z
  .string()
  .refine(
    (value) =>
      Array.from(value).length >= 1 &&
      Array.from(value).length <= VERSION_LABEL_MAX_CODE_POINTS &&
      /[^\p{Default_Ignorable_Code_Point}\p{Zs}]/u.test(value) &&
      !/[^\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}\u200D]/u.test(value),
    'Label must contain 1–80 Unicode code points using letters, marks, numbers, punctuation, symbols, spaces, or joined emoji.',
  )
export const VersionLabelInputSchema = z
  .string()
  .transform((value) =>
    value.normalize('NFC').replace(/^\p{Zs}+|\p{Zs}+$/gu, ''),
  )
  .pipe(VersionLabelSchema)

/** Query parameters used by the multipart replacement endpoint. */
export const ArtifactVersionUpdateQuerySchema = z
  .object({
    label: VersionLabelInputSchema.optional(),
    expected_version: z
      .string()
      .transform((value) => value.trim() || undefined)
      .optional(),
    artifact_kind: z.literal('static_site').optional(),
    base_version: z.string().trim().min(1).optional(),
    delete_path: z.array(z.string().min(1)).max(1000).optional(),
  })
  .superRefine((value, ctx) => {
    if (
      (value.base_version !== undefined || value.delete_path !== undefined) &&
      value.artifact_kind !== 'static_site'
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Inheritance requires a static site.',
      })
    }
    if (value.delete_path !== undefined && !value.base_version) {
      ctx.addIssue({
        code: 'custom',
        message: 'Deletion requires a base version.',
      })
    }
    if (
      value.base_version &&
      value.expected_version !== undefined &&
      value.expected_version.trim() !== value.base_version
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Expected version must match the base.',
      })
    }
  })
export type ArtifactVersionUpdateQuery = z.infer<
  typeof ArtifactVersionUpdateQuerySchema
>

/** Portable file-part surface shared by browser and Node FormData values. */
export interface MultipartFilePart {
  readonly name: string
  readonly size: number
  readonly type: string
  arrayBuffer(): Promise<ArrayBuffer>
}

/** Preserve the file and its bytes without depending on a global File class. */
export const MultipartFilePartSchema = z.custom<MultipartFilePart>((value) => {
  if (typeof value !== 'object' || value === null) return false
  return (
    'name' in value &&
    typeof value.name === 'string' &&
    'size' in value &&
    typeof value.size === 'number' &&
    Number.isInteger(value.size) &&
    value.size >= 0 &&
    'type' in value &&
    typeof value.type === 'string' &&
    'arrayBuffer' in value &&
    typeof value.arrayBuffer === 'function'
  )
}, 'Expected a multipart file part')

/** Repeated multipart keys are represented by FormData.getAll(key) arrays. */
export const ArtifactVersionUpdateFormSchema = z.object({
  file: z.array(MultipartFilePartSchema).min(1),
})
export type ArtifactVersionUpdateForm = z.infer<
  typeof ArtifactVersionUpdateFormSchema
>

/**
 * Required file parts and metadata in the multipart upload form. `link_expires_at` and
 * `slack_notify` retain their wire strings because FormData does not carry
 * JSON booleans/nulls; `link_expires_at: "null"` means no expiry.
 */
export const ArtifactUploadFormSchema = ArtifactVersionUpdateFormSchema.extend({
  visibility: VisibilitySchema.optional(),
  grant_email: z.array(z.string()).optional(),
  container_id: z.string().optional(),
  link_expires_at: z.string().optional(),
  slack_notify: z.string().optional(),
})
export type ArtifactUploadForm = z.infer<typeof ArtifactUploadFormSchema>

export const UploadWarningSchema = z.object({
  code: z.literal('slack_reauthorization_required'),
  message: z.string(),
})
export type UploadWarning = z.infer<typeof UploadWarningSchema>

const SkillCheckSkillSchema = z.object({
  skill_id: ArtifactIdSchema,
  name: stringId,
  version: z.number().int().positive(),
})

export const SkillCheckSchema = z
  .object({
    status: z.enum([
      'match',
      'chosen',
      'different_skill',
      'older_version',
      'not_read',
      'no_default',
    ]),
    used: SkillCheckSkillSchema.optional().describe(
      'The skill version the sharer read in the 2 hours before the share.',
    ),
    expected: SkillCheckSkillSchema.optional().describe(
      "The current version of the skill this share should follow: the skill the file's previous version followed, else the destination's default skill.",
    ),
    message: z
      .string()
      .min(1)
      .describe('What this means and, when they differ, what to do next.'),
  })
  .describe(
    "How the share compares with the destination's default skill. Present only where the workspace has skills turned on and there is a default skill or a skill read to compare. The share is saved either way.",
  )
export type SkillCheck = z.infer<typeof SkillCheckSchema>

const MissingImagesSchema = z
  .array(z.string())
  .describe(
    'Local image paths the Markdown refers to that Artifact Share has no file for.',
  )
  .optional()

export const ArtifactUploadResponseSchema = z.object({
  id: stringId,
  versionId: stringId,
  artifactKind: UploadArtifactKindSchema,
  // The legacy single-file response always includes these fields. The
  // static-site helper can omit them when only the artifact identity is
  // available, so the shared response contract keeps both variants readable.
  visibility: VisibilitySchema.optional(),
  link_expires_at: nullableTimestamp.optional(),
  // The legacy single-file endpoint returns this field; the static-site
  // helper omits it because its destination is carried in the query string.
  containerId: stringId.nullable().optional(),
  shareUrl: url,
  /** Present only for publish-key requests. */
  created: z.boolean().optional(),
  warnings: z.array(UploadWarningSchema).optional(),
  missing_images: MissingImagesSchema,
  skill_check: SkillCheckSchema.optional(),
})
export type ArtifactUploadResponse = z.infer<
  typeof ArtifactUploadResponseSchema
>

export const ArtifactVersionUpdateResponseSchema = z.object({
  number: z.number().int().positive().optional(),
  label: VersionLabelSchema.nullable().optional(),
  id: stringId.optional(),
  versionId: stringId,
  shareUrl: url
    .describe(
      'Publisher version appends return the stable app /a/:id viewer URL, independent of current visibility. Normal viewer authorization and host routing apply.',
    )
    .optional(),
  /** Static-site replacement responses include this field. */
  artifactKind: UploadArtifactKindSchema.optional(),
  missing_images: MissingImagesSchema,
  skill_check: SkillCheckSchema.optional(),
})
export type ArtifactVersionUpdateResponse = z.infer<
  typeof ArtifactVersionUpdateResponseSchema
>

export const ArtifactVersionLookupResponseSchema = z.object({
  id: stringId,
  currentVersionId: stringId.nullable(),
})
export type ArtifactVersionLookupResponse = z.infer<
  typeof ArtifactVersionLookupResponseSchema
>

export const ArtifactsListQuerySchema = z
  .object({
    q: z.string().max(500).optional(),
    owner_user_ids: z
      .array(z.string().min(1).max(200))
      .max(100)
      .transform((ids) => [...new Set(ids)].sort())
      .optional(),
    date_field: z.enum(['updated', 'viewed']).optional(),
    days: z.enum(['7', '30', '90']).optional(),
    from: z.string().min(1).optional(),
    to: z.string().min(1).optional(),
    /** Empty string selects the unfiled home list. */
    project_id: z.string().optional(),
    query: z.string().optional(),
    cursor: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    const searchMode = [
      value.q,
      value.owner_user_ids,
      value.date_field,
      value.days,
      value.from,
      value.to,
    ].some((v) => v !== undefined)
    const invalid = (path: string) =>
      ctx.addIssue({
        code: 'custom',
        path: [path],
        message: 'Invalid search filters (validation_failed).',
      })
    if (searchMode && value.query !== undefined) invalid('query')
    if (value.days || value.from || value.to || value.date_field) {
      if (!value.date_field) invalid('date_field')
      if (value.days && (value.from !== undefined || value.to !== undefined))
        invalid('days')
      if (!value.days && !value.from && !value.to) invalid('date_field')
    }
    const bound = (text: string | undefined, end: boolean) => {
      if (text === undefined) return undefined
      const day = text.slice(0, 10)
      const date = new Date(text)
      if (
        !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
          text,
        ) ||
        (text.length > 10 &&
          (Number(text.slice(11, 13)) > 23 ||
            Number(text.slice(14, 16)) > 59)) ||
        !Number.isFinite(date.getTime()) ||
        new Date(day).toISOString().slice(0, 10) !== day
      ) {
        invalid(end ? 'to' : 'from')
        return undefined
      }
      return date.getTime() + (end && text.length === 10 ? 86400000 : 0)
    }
    const from = bound(value.from, false),
      to = bound(value.to, true)
    if (from !== undefined && to !== undefined && from >= to) invalid('to')
  })
export type ArtifactsListQuery = z.infer<typeof ArtifactsListQuerySchema>

export const ArtifactIncludeSchema = z.enum(['versions', 'comments'])
export type ArtifactInclude = z.infer<typeof ArtifactIncludeSchema>

/** Parsed query values after URLSearchParams handling. */
export const ArtifactReadQuerySchema = z.object({
  version_id: z.string().trim().min(1).optional(),
  offset: z.number().int().nonnegative().optional(),
  include: z.array(ArtifactIncludeSchema).optional(),
})
export type ArtifactReadQuery = z.infer<typeof ArtifactReadQuerySchema>

/** Raw query values before converting the decimal offset. */
export const ArtifactReadQueryParamsSchema = z.object({
  version_id: z.string().trim().min(1).optional(),
  offset: z.string().regex(/^\d+$/).optional(),
  // URLSearchParams.getAll('include') retains comma-separated values from
  // requests such as include=versions,comments, so validate the raw values
  // without changing the wire representation.
  include: z
    .array(z.string())
    .optional()
    .superRefine((values, context) => {
      if (!values) return
      for (const [index, value] of values.entries()) {
        for (const item of value.split(',')) {
          const candidate = item.trim()
          if (!candidate) continue
          if (!ArtifactIncludeSchema.safeParse(candidate).success) {
            context.addIssue({
              code: 'custom',
              path: [index],
              message: 'include must be versions or comments',
            })
          }
        }
      }
    }),
})
export type ArtifactReadQueryParams = z.infer<
  typeof ArtifactReadQueryParamsSchema
>

export const CLI_STATIC_METADATA_HEADER = 'X-ArtifactShare-Static-Metadata'
// A CLI sends the artifact kinds it understands beyond the original set.
// Released CLIs reject a whole list or resolve response that contains a kind
// they do not know, so the server only reports newer kinds to clients that
// name them here.
export const CLI_ARTIFACT_KINDS_HEADER = 'X-ArtifactShare-Artifact-Kinds'
export const CLI_FOLLOWED_SKILL_HEADER = 'X-ArtifactShare-Followed-Skill'
export const CLI_WITHOUT_SKILL_HEADER = 'X-ArtifactShare-Without-Skill'

export const ArtifactVersionSummarySchema = z.object({
  retain_versions: z.number().int().positive().nullable(),
  version_count: z.number().int().nonnegative(),
  total_size_bytes: z.number().int().nonnegative(),
})
export type ArtifactVersionSummary = z.infer<
  typeof ArtifactVersionSummarySchema
>

export const ArtifactVersionSchema = z.object({
  label: VersionLabelSchema.optional(),
  version_id: stringId,
  status: z.string(),
  size_bytes: z.number().nonnegative(),
  created_at: timestamp,
  published_at: nullableTimestamp,
  is_current: z.boolean(),
  creator: z
    .object({
      kind: z.enum(['human', 'agent']),
      name: z.string(),
      email: z.string().nullable(),
      agent_profile_id: stringId.nullable(),
    })
    .nullable(),
})
export type ArtifactVersion = z.infer<typeof ArtifactVersionSchema>

export const ArtifactVersionsResponseSchema =
  ArtifactVersionSummarySchema.extend({
    id: stringId,
    versions: z.array(ArtifactVersionSchema),
    limit: z.number().int().positive(),
    has_more: z.boolean(),
    next_cursor: z.string().nullable(),
  })
export type ArtifactVersionsResponse = z.infer<
  typeof ArtifactVersionsResponseSchema
>

export const ArtifactReadResponseSchema = z.object({
  // Compatibility with released source responses; updated CLI reads attach all three.
  ...ArtifactVersionSummarySchema.partial().shape,
  id: stringId,
  title: z.string(),
  visibility: VisibilitySchema,
  share_url: url,
  version_id: stringId,
  format: z.enum(['html', 'markdown']),
  content: z.string(),
  size_bytes: z.number().nonnegative(),
  truncated: z.boolean(),
  next_offset: z.number().int().nonnegative().nullable(),
  link_expires_at: nullableTimestamp.optional(),
  project_id: stringId.nullable().optional(),
  versions: z.array(ArtifactVersionSchema).optional(),
  versions_has_more: z.boolean().optional(),
  comments: z.array(z.lazy(() => CommentThreadSchema)).optional(),
  comments_has_more: z.boolean().optional(),
})
export type ArtifactReadResponse = z.infer<typeof ArtifactReadResponseSchema>

export const PublisherSingleFileReadResponseSchema =
  ArtifactReadResponseSchema.omit({
    version_count: true,
    total_size_bytes: true,
  }).extend({
    visibility: VisibilitySchema,
  })
export const PublisherStaticSiteReadResponseSchema = z.object({
  id: stringId,
  title: z.string(),
  share_url: url,
  version_id: stringId,
  artifact_kind: z.literal('static_site'),
  visibility: VisibilitySchema,
  project_id: stringId.nullable(),
  link_expires_at: nullableTimestamp,
  retain_versions: z.number().int().min(1).nullable(),
})
export const ArtifactGetResponseSchema = z.union([
  ArtifactReadResponseSchema,
  PublisherStaticSiteReadResponseSchema.extend(
    ArtifactVersionSummarySchema.omit({ retain_versions: true }).partial()
      .shape,
  ),
])
export type ArtifactGetResponse = z.infer<typeof ArtifactGetResponseSchema>
export const PublisherArtifactReadResponseSchema = z.union([
  PublisherSingleFileReadResponseSchema,
  PublisherStaticSiteReadResponseSchema,
])
export type PublisherArtifactReadResponse = z.infer<
  typeof PublisherArtifactReadResponseSchema
>
export const PublisherRetentionRequestSchema = z
  .object({
    retain_versions: z.number().int().min(1).nullable(),
  })
  .strict()
export const PublisherDestinationRequestSchema = z
  .object({
    project_id: stringId.nullable(),
    notify: z.boolean().optional(),
  })
  .strict()
export const PublisherDestinationResponseSchema = z.object({
  id: stringId,
  project_id: stringId.nullable(),
  visibility: z.enum(['private', 'project']),
})
export const PublisherDestinationListResponseSchema = z.object({
  choose_url: url,
  destinations: z.array(
    z.object({
      project_id: stringId,
      name: z.string(),
      base_visibility: ProjectBaseVisibilitySchema,
      has_guests: z.boolean(),
      slack_channel: z.string().nullable(),
      can_post: z.boolean(),
    }),
  ),
})
export const PublisherAdoptRequestSchema = z
  .object({
    publisher_client_id: stringId,
  })
  .strict()
export const PublisherAdoptResponseSchema = z
  .object({
    id: stringId,
    publisher_client_id: stringId,
  })
  .strict()

export const ArtifactDeleteResponseSchema = z.object({
  id: stringId,
  deleted: z.literal(true),
})
export type ArtifactDeleteResponse = z.infer<
  typeof ArtifactDeleteResponseSchema
>

export const ArtifactAppendRequestSchema = z.object({
  content: z.string().min(1),
})
export type ArtifactAppendRequest = z.infer<typeof ArtifactAppendRequestSchema>

export const ArtifactAppendResponseSchema = z.object({
  id: stringId.optional(),
  versionId: stringId,
  shareUrl: url.optional(),
  artifactKind: UploadArtifactKindSchema.optional(),
  missing_images: MissingImagesSchema,
  skill_check: SkillCheckSchema.optional(),
})
export type ArtifactAppendResponse = z.infer<
  typeof ArtifactAppendResponseSchema
>

export const DownloadManifestFileSchema = z.object({
  path: z.string().min(1),
  size_bytes: z.number().int().nonnegative(),
  content_type: z.string().min(1),
  sha256: z.string(),
})
export type DownloadManifestFile = z.infer<typeof DownloadManifestFileSchema>

export const DownloadManifestResponseSchema = z.object({
  id: ArtifactIdSchema,
  share_url: url,
  version_id: stringId,
  artifact_kind: UploadArtifactKindSchema,
  files: z.array(DownloadManifestFileSchema),
  total_size_bytes: z.number().int().nonnegative(),
  project_id: stringId.nullable().optional(),
})
export type DownloadManifestResponse = z.infer<
  typeof DownloadManifestResponseSchema
>

export const ArtifactsListEntrySchema = z.object({
  // Accept older servers without inventing summaries; new list pages always emit them.
  ...ArtifactVersionSummarySchema.partial().shape,
  id: ArtifactIdSchema,
  title: z.string(),
  share_url: url,
  visibility: VisibilitySchema,
  link_expires_at: nullableTimestamp.optional(),
  updated_at: timestamp,
  project_id: stringId.nullable(),
  owner_user_id: z.string().optional(),
  owner_email: z.string().optional(),
  artifact_kind: ArtifactKindSchema.optional(),
  excerpt: z.string().optional(),
  group_size: z.number().int().positive().optional(),
  group_size_relation: z.enum(['eq', 'gte']).optional(),
})
export type ArtifactsListEntry = z.infer<typeof ArtifactsListEntrySchema>

export const ArtifactsListResponseSchema = z.object({
  total: z
    .object({
      value: z.number().int().nonnegative(),
      relation: z.enum(['eq', 'gte']),
    })
    .optional(),
  search_hint: z.string().optional(),
  artifacts: z.array(ArtifactsListEntrySchema),
  limit: z.number().int().nonnegative(),
  has_more: z.boolean(),
  next_cursor: z.string().nullable(),
})
export type ArtifactsListResponse = z.infer<typeof ArtifactsListResponseSchema>

export const MAX_COMMENT_PAGE_NUMBER = 100_000

export const CommentAnchorSchema = z.union([
  z
    .object({
      kind: z.literal('artifact'),
      quoted_text: z.null(),
      state: z.null(),
      // PDF page comments: the page open when posting, and the version it was
      // posted on (null once that version is deleted; a version without a
      // number has a null number). All three appear together or not at all.
      page_number: z
        .number()
        .int()
        .min(1)
        .max(MAX_COMMENT_PAGE_NUMBER)
        .optional(),
      version_id: z.string().nullable().optional(),
      version_number: z.number().int().positive().nullable().optional(),
    })
    .refine(
      (anchor) =>
        [anchor.page_number, anchor.version_id, anchor.version_number].every(
          (value) => value === undefined,
        ) ||
        (anchor.page_number !== undefined &&
          anchor.version_id !== undefined &&
          anchor.version_number !== undefined),
      { message: 'page_number, version_id and version_number go together' },
    ),
  z.object({
    kind: z.literal('text'),
    page_number: z.never().optional(),
    version_number: z.never().optional(),
    quoted_text: z.string(),
    state: z.enum(['attached', 'orphaned']),
    position_state: z.enum(['attached', 'needs-check', 'unchecked']).optional(),
    quote_before: z.string().optional(),
    quote_after: z.string().optional(),
    locus: z
      .object({
        headings: z.array(z.string().max(120)).max(6),
        block_text: z.string().max(600),
      })
      .optional(),
    version_id: z.string().nullable().optional(),
    // Page location: the file or route path, plus a `#/…` or `#!/…` hash
    // route on static sites. Older responses omit it.
    target_path: z.string().optional(),
    ambiguous_at_creation: z.boolean().optional(),
  }),
])
export type CommentAnchor = z.infer<typeof CommentAnchorSchema>

export const CommentMessageSchema = z.object({
  message_id: stringId,
  author_name: z.string().nullable(),
  author_email: z.string(),
  agent: z.string().nullable(),
  body: z.string(),
  created_at: timestamp,
  updated_at: timestamp,
})
export type CommentMessage = z.infer<typeof CommentMessageSchema>

export const CommentThreadSchema = z.object({
  message_count: z.number().int().nonnegative(),
  reply_count: z.number().int().nonnegative(),
  older_cursor: z.string().nullable(),
  id: stringId,
  status: z.enum(['open', 'resolved']),
  resolved_at: nullableTimestamp,
  created_at: timestamp,
  updated_at: timestamp,
  anchor: CommentAnchorSchema,
  messages: z.array(CommentMessageSchema).max(51),
})
export type CommentThread = z.infer<typeof CommentThreadSchema>

export const CommentPostRequestSchema = z
  .object({
    // An invalid action must not fall back to a new comment post.
    action: z.never().optional(),
    body: z.string().min(1).max(4000),
    reply_to: z.string().min(1).max(128).optional(),
    quote: z.string().min(1).max(1000).optional(),
    quote_before: z.string().max(400).optional(),
    quote_after: z.string().max(400).optional(),
    agent: z
      .string()
      .refine(
        (value) => value.trim().length <= 30,
        'agent must contain at most 30 characters after trimming',
      )
      .optional(),
    client_mutation_id: z.string().min(1).max(128).optional(),
  })
  .superRefine((value, context) => {
    if (value.reply_to !== undefined && value.quote !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['quote'],
        message: 'A quote can only anchor a new thread, not a reply.',
      })
    }
    if (
      value.quote === undefined &&
      (value.quote_before !== undefined || value.quote_after !== undefined)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['quote'],
        message: 'quote_before and quote_after require quote',
      })
    }
  })
export type CommentPostRequest = z.infer<typeof CommentPostRequestSchema>

export const CommentEditRequestSchema = z.object({
  action: z.literal('edit'),
  message_id: stringId.max(128),
  body: z.string().min(1).max(4000),
})
export type CommentEditRequest = z.infer<typeof CommentEditRequestSchema>

export const CommentResolveRequestSchema = z.object({
  action: z.literal('resolve'),
  thread_id: stringId.max(128),
})
export type CommentResolveRequest = z.infer<typeof CommentResolveRequestSchema>

export const CommentReopenRequestSchema = z.object({
  action: z.literal('reopen'),
  thread_id: stringId.max(128),
})
export type CommentReopenRequest = z.infer<typeof CommentReopenRequestSchema>

export const CommentDeleteRequestSchema = z.object({
  action: z.literal('delete'),
  thread_id: stringId.max(128),
  message_id: stringId.max(128).optional(),
})
export type CommentDeleteRequest = z.infer<typeof CommentDeleteRequestSchema>

export const CommentActionRequestSchema = z.union([
  CommentEditRequestSchema,
  CommentResolveRequestSchema,
  CommentReopenRequestSchema,
  CommentDeleteRequestSchema,
])
export type CommentActionRequest = z.infer<typeof CommentActionRequestSchema>

export const CommentRequestSchema = z.union([
  CommentActionRequestSchema,
  CommentPostRequestSchema,
])
export type CommentRequest = z.infer<typeof CommentRequestSchema>

export const CommentsListResponseSchema = z.object({
  artifact_id: stringId,
  share_url: url.nullable().optional(),
  comments: z.array(CommentThreadSchema),
  has_more: z.boolean().optional(),
})
export type CommentsListResponse = z.infer<typeof CommentsListResponseSchema>

export const CommentPostResponseSchema = z.object({
  artifact_id: stringId,
  share_url: url.nullable().optional(),
  thread_id: stringId,
  reply: z.boolean(),
  thread: CommentThreadSchema.optional(),
  changed_message: CommentMessageSchema.optional(),
  refresh_required: z.boolean().optional(),
})
export type CommentPostResponse = z.infer<typeof CommentPostResponseSchema>

export const CommentActionResponseSchema = z.object({
  artifact_id: stringId,
  share_url: url.nullable().optional(),
  thread_id: stringId,
  thread: CommentThreadSchema.optional(),
  changed_message: CommentMessageSchema.optional(),
  refresh_required: z.boolean().optional(),
})
export type CommentActionResponse = z.infer<typeof CommentActionResponseSchema>

export const CommentDeleteResponseSchema = z.object({
  artifact_id: stringId,
  share_url: url.nullable().optional(),
  thread_id: stringId,
  deleted: z.literal(true),
  thread_deleted: z.boolean(),
  deleted_message_id: stringId.optional(),
  refresh_required: z.boolean().optional(),
  thread: CommentThreadSchema.optional(),
})
export type CommentDeleteResponse = z.infer<typeof CommentDeleteResponseSchema>

export const ProjectListEntrySchema = z.object({
  id: stringId,
  name: z.string(),
  description: z.string().nullable(),
  // Agent-scoped listings deliberately use the public value "restricted".
  base_visibility: z.string().min(1),
  file_count: z.number().int().nonnegative().nullable(),
  updated_at: timestamp.nullable(),
  default_skill: z
    .object({ id: ArtifactIdSchema, name: stringId })
    .nullable()
    .optional(),
})
export type ProjectListEntry = z.infer<typeof ProjectListEntrySchema>

export const ProjectsListResponseSchema = z.object({
  projects: z.array(ProjectListEntrySchema),
})
export type ProjectsListResponse = z.infer<typeof ProjectsListResponseSchema>

export const ProjectCreateRequestSchema = z.object({
  name: z.string().min(1),
  description: z.string().nullable().optional(),
  base_visibility: ProjectBaseVisibilitySchema.nullable().optional(),
})
export type ProjectCreateRequest = z.infer<typeof ProjectCreateRequestSchema>

export const ProjectCreateResponseSchema = z.object({
  project: z.object({
    id: stringId,
    name: z.string(),
    description: z.string().nullable(),
    base_visibility: ProjectBaseVisibilitySchema,
  }),
})
export type ProjectCreateResponse = z.infer<typeof ProjectCreateResponseSchema>

export const ProjectEditRequestSchema = z
  .object({
    name: z.string().optional(),
    description: z.string().nullable().optional(),
    base_visibility: ProjectBaseVisibilitySchema.nullable().optional(),
    workspace_default_role: ProjectWorkspaceDefaultRoleSchema.optional(),
    add_emails: z.array(z.string()).optional(),
    remove_emails: z.array(z.string()).optional(),
    archived: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one project edit field is required',
  })
export type ProjectEditRequest = z.infer<typeof ProjectEditRequestSchema>

export const ProjectEditResponseSchema = z.object({
  project: z.object({
    id: stringId,
    name: z.string(),
    description: z.string().nullable(),
    base_visibility: ProjectBaseVisibilitySchema,
    workspace_default_role: ProjectWorkspaceDefaultRoleSchema.optional(),
    file_count: z.number().int().nonnegative().nullable(),
    archived: z.boolean(),
  }),
  audience: z.array(z.string()),
})
export type ProjectEditResponse = z.infer<typeof ProjectEditResponseSchema>

export const CliEditableVisibilitySchema = z.enum([
  'private',
  'workspace',
  'project',
  'link',
])
export type CliEditableVisibility = z.infer<typeof CliEditableVisibilitySchema>

export const CliDestinationSchema = z.union([
  z.literal('home'),
  z.object({ project_id: stringId }),
])
export type CliDestination = z.infer<typeof CliDestinationSchema>

const CliEditDestinationSchema = z.union([
  z.literal('home'),
  z.object({ project_id: z.string().trim().min(1) }),
])

export const CliEditRequestSchema = z
  .object({
    retain_versions: z.number().int().min(1).nullable().optional(),
    title: z.string().optional(),
    visibility: CliEditableVisibilitySchema.optional(),
    link_expires_at: z.string().nullable().optional(),
    add_emails: z.array(z.string()).optional(),
    remove_emails: z.array(z.string()).optional(),
    destination: CliEditDestinationSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one edit field is required',
  })
export type CliEditRequest = z.infer<typeof CliEditRequestSchema>

export const CliArtifactReferenceSchema = z.object({
  id: stringId,
  url: url.nullable().optional(),
})
export type CliArtifactReference = z.infer<typeof CliArtifactReferenceSchema>

export const CliArtifactDestinationSchema = z.union([
  z.object({ type: z.literal('home'), project_id: z.null() }),
  z.object({ type: z.literal('project'), project_id: stringId }),
])
export type CliArtifactDestination = z.infer<
  typeof CliArtifactDestinationSchema
>

export const CliMoveAudienceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unchanged') }),
  z.object({ kind: z.literal('adopted_project'), from: z.literal('private') }),
  z.object({
    kind: z.literal('kept_private'),
    reason: z.enum(['workspace_project', 'external_members', 'requested']),
    hint: z.string(),
  }),
])
export type CliMoveAudience = z.infer<typeof CliMoveAudienceSchema>

export const CliEditResponseSchema = z.object({
  retain_versions: z.number().int().min(1).nullable().optional(),
  deleted_versions: z.number().int().min(0).optional(),
  artifact: CliArtifactReferenceSchema,
  title: z.string(),
  destination: CliArtifactDestinationSchema,
  share: z.object({
    visibility: VisibilitySchema,
    link_expires_at: nullableTimestamp.optional(),
    audience: CliMoveAudienceSchema.optional(),
  }),
})
export type CliEditResponse = z.infer<typeof CliEditResponseSchema>

export const CliMoveRequestSchema = z.object({
  destination: CliDestinationSchema,
  keep_visibility: z.boolean().optional(),
})
export type CliMoveRequest = z.infer<typeof CliMoveRequestSchema>

export const CliMoveResponseSchema = z.object({
  artifact: CliArtifactReferenceSchema,
  destination: CliArtifactDestinationSchema,
  share: z.object({
    visibility: VisibilitySchema,
    project_audience_may_change: z.boolean(),
    audience: CliMoveAudienceSchema.optional(),
  }),
})
export type CliMoveResponse = z.infer<typeof CliMoveResponseSchema>

export const ResolveQuerySchema = z.object({ q: z.string().trim().min(1) })
export type ResolveQuery = z.infer<typeof ResolveQuerySchema>

export const ResolveMatchSchema = z.object({
  kind: z.enum(['url', 'id', 'title', 'project_name']),
  confidence: z.enum(['exact', 'candidate']),
})
export type ResolveMatch = z.infer<typeof ResolveMatchSchema>

export const ArtifactResolveCandidateSchema = z.object({
  kind: z.literal('artifact'),
  id: stringId,
  title: z.string(),
  artifact_kind: ArtifactKindSchema,
  visibility: VisibilitySchema,
  project: z.object({ id: stringId, name: z.string() }).nullable(),
  owner: z.object({ id: stringId, email: z.string() }),
  updated_at: timestamp,
  match: ResolveMatchSchema,
})
export type ArtifactResolveCandidate = z.infer<
  typeof ArtifactResolveCandidateSchema
>

export const VersionResolveCandidateSchema = z.object({
  kind: z.literal('version'),
  id: stringId,
  artifact_id: stringId,
  version_id: stringId,
  ordinal: z.number().int().nonnegative(),
  is_current: z.boolean(),
  published_at: nullableTimestamp,
  size_bytes: z.number().nonnegative(),
  match: ResolveMatchSchema,
})
export type VersionResolveCandidate = z.infer<
  typeof VersionResolveCandidateSchema
>

export const ProjectResolveCandidateSchema = z.object({
  kind: z.literal('project'),
  id: stringId,
  name: z.string(),
  description: z.string().nullable(),
  base_visibility: z.string().min(1),
  file_count: z.number().int().nonnegative(),
  updated_at: timestamp,
  match: ResolveMatchSchema,
})
export type ProjectResolveCandidate = z.infer<
  typeof ProjectResolveCandidateSchema
>

export const ResolveCandidateSchema = z.union([
  ArtifactResolveCandidateSchema,
  VersionResolveCandidateSchema,
  ProjectResolveCandidateSchema,
])
export type ResolveCandidate = z.infer<typeof ResolveCandidateSchema>

export const ResolveResponseSchema = z.object({
  query: z.string(),
  candidates: z.array(ResolveCandidateSchema),
  has_more: z.boolean(),
})
export type ResolveResponse = z.infer<typeof ResolveResponseSchema>

export const CLI_API_STATUS_CODES = {
  ok: 200,
  badRequest: 400,
  unauthorized: 401,
  paymentRequired: 402,
  forbidden: 403,
  notFound: 404,
  methodNotAllowed: 405,
  conflict: 409,
  requestEntityTooLarge: 413,
  unsupportedMediaType: 415,
  tooManyRequests: 429,
  badGateway: 502,
  internalServerError: 500,
  serviceUnavailable: 503,
} as const

export type CliApiAuth = 'public' | 'session' | 'bearer' | 'bearer_or_session'

/**
 * Status metadata documents existing behavior; consumers should still use
 * the response schemas for body validation. Upload and version-update entries
 * are included because the CLI calls those existing non-/api/cli paths.
 */
export const CLI_API_ENDPOINTS = {
  authRefresh: {
    path: '/api/cli/auth/refresh',
    method: 'POST',
    auth: 'public' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 405] as const,
  },
  authRefreshCredentials: {
    path: '/api/cli/auth/refresh-credentials',
    method: 'POST',
    auth: 'bearer' as const,
    successStatus: 200,
    errorStatuses: [401, 403, 405] as const,
  },
  authRevoke: {
    path: '/api/cli/auth/revoke',
    method: 'POST',
    auth: 'public' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 405, 503] as const,
  },
  deviceApproval: {
    path: '/api/cli/device-approval',
    method: 'GET',
    auth: 'session' as const,
    successStatus: 200,
    errorStatuses: [401] as const,
  },
  artifactsList: {
    path: '/api/cli/artifacts',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 503] as const,
  },
  artifactVersions: {
    path: '/api/cli/artifacts/:id/versions',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404] as const,
  },
  artifactRead: {
    path: '/api/cli/artifacts/:id',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 409] as const,
  },
  artifactAdopt: {
    path: '/api/cli/artifacts/:id/adopt',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 405, 409, 415] as const,
  },
  publisherRetentionEdit: {
    path: '/api/cli/shareables/:id/edit',
    method: 'PATCH',
    auth: 'bearer' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 405] as const,
  },
  publisherDestinationsList: {
    path: '/api/cli/destinations',
    method: 'GET',
    auth: 'bearer' as const,
    successStatus: 200,
    errorStatuses: [401, 403] as const,
  },
  publisherDestinationSet: {
    path: '/api/cli/shareables/:id/destination',
    method: 'PUT',
    auth: 'bearer' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 405, 409] as const,
  },
  artifactDelete: {
    path: '/api/cli/artifacts/:id',
    method: 'DELETE',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [401, 403, 404, 405, 502] as const,
  },
  artifactAppend: {
    path: '/api/cli/artifacts/:id/append',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 405, 409, 413, 415, 502] as const,
  },
  // Publisher returns source bytes for single files and a manifest for static sites; other presets always return a manifest.
  artifactDownloadManifest: {
    path: '/api/cli/artifacts/:id/download',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 409] as const,
  },
  artifactDownloadFile: {
    path: '/api/cli/artifacts/:id/download/*',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 409] as const,
  },
  commentsList: {
    path: '/api/cli/artifacts/:id/comments',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404] as const,
  },
  commentsPostOrAction: {
    path: '/api/cli/artifacts/:id/comments',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 405, 409, 429, 502] as const,
  },
  projectsList: {
    path: '/api/cli/projects',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [401, 403] as const,
  },
  projectsCreate: {
    path: '/api/cli/projects',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 402, 403, 405, 409] as const,
  },
  projectEdit: {
    path: '/api/cli/projects/:id',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 405, 409] as const,
  },
  artifactEdit: {
    path: '/api/cli/shareables/:id/edit',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 402, 403, 404, 405, 409, 429, 502] as const,
  },
  artifactMove: {
    path: '/api/cli/shareables/:id/move',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 405] as const,
  },
  resolve: {
    path: '/api/cli/resolve',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403] as const,
  },
  skillPublish: {
    path: '/api/cli/skills',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 409, 413, 500, 502] as const,
  },
  skillGet: {
    path: '/api/cli/skills/:id',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 409] as const,
  },
  skillFile: {
    path: '/api/cli/skills/:id/files/*',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 409] as const,
  },
  skillDefaultGet: {
    path: '/api/cli/skills/default',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 409] as const,
  },
  skillDefaultSet: {
    path: '/api/cli/skills/default',
    method: 'PUT',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404] as const,
  },
  whoami: {
    path: '/api/cli/whoami',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [401, 403] as const,
  },
  doctor: {
    path: '/api/cli/doctor',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [401, 403] as const,
  },
  artifactUpload: {
    path: '/api/shareables/uploads',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [
      400, 401, 402, 403, 404, 409, 413, 415, 429, 500, 502,
    ] as const,
  },
  artifactVersionLookup: {
    path: '/api/shareables/:id/versions',
    method: 'GET',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [401, 403, 404] as const,
  },
  artifactVersionUpdate: {
    path: '/api/shareables/:id/versions',
    method: 'POST',
    auth: 'bearer_or_session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403, 404, 409, 413, 415, 502] as const,
  },
  deviceCode: {
    path: '/api/auth/device/code',
    method: 'POST',
    auth: 'public' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 429, 500] as const,
  },
  deviceToken: {
    path: '/api/auth/device/token',
    method: 'POST',
    auth: 'public' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 429, 500] as const,
  },
  deviceVerify: {
    path: '/api/auth/device',
    method: 'GET',
    // Lookup is public; a cookie session also claims a pending code.
    auth: 'public' as const,
    successStatus: 200,
    errorStatuses: [400] as const,
  },
  deviceDeny: {
    path: '/api/auth/device/deny',
    method: 'POST',
    auth: 'session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403] as const,
  },
  deviceApprove: {
    path: '/api/auth/device/approve',
    method: 'POST',
    auth: 'session' as const,
    successStatus: 200,
    errorStatuses: [400, 401, 403] as const,
  },
} as const

export type CliApiEndpoint =
  (typeof CLI_API_ENDPOINTS)[keyof typeof CLI_API_ENDPOINTS]

export const SkillLegacyDiagnosticSchema = z.object({
  path: z.string(),
  present: z.boolean(),
  managed: z.boolean(),
  coexistence: z.boolean(),
  hint: z.string().nullable(),
})
const SkillTargetIdentityShape = {
  aliases: z
    .array(
      z.object({
        tool: z.string(),
        scope: z.string(),
        path: z.string().nullable(),
        folder_path: z.string().nullable(),
      }),
    )
    .optional(),
  resolved_folder_path: z.string().nullable().optional(),
}
export const SkillFolderDiagnosticSchema = z.object({
  ...SkillTargetIdentityShape,
  folder_path: z.string().nullable(),
  complete: z.boolean(),
  current: z.boolean(),
  older_version: z.boolean(),
  missing_files: z.array(z.string()),
  different_files: z.array(z.string()),
  modified_files: z.array(z.string()),
  user_links: z.array(z.string()).optional(),
  interrupted_update: z.boolean().optional(),
  ownership_manifest: z.enum(['valid', 'absent', 'invalid']),
  legacy_rule: SkillLegacyDiagnosticSchema.optional(),
})
const LocalSkillTargetSchema = SkillFolderDiagnosticSchema.extend({
  tool: z.string(),
  scope: z.string(),
  path: z.string().nullable(),
  available: z.boolean().optional(),
  code: z.string().optional(),
  hint: z.string().optional(),
  installed: z.boolean(),
  managed: z.boolean(),
  installed_version: z.number().nullable(),
  update_available: z.boolean(),
})
export const SkillsListDataSchema = z.object({
  bundled_version: z.number(),
  targets: z.array(LocalSkillTargetSchema.extend({ detected: z.boolean() })),
})
export const DoctorSkillsDataSchema = z.object({
  bundled_version: z.number(),
  update_available: z.boolean(),
  update_command: z.string().nullable(),
  targets: z.array(
    LocalSkillTargetSchema.extend({ update_command: z.string().nullable() }),
  ),
})
export const SkillLegacyActionSchema = z.object({
  path: z.string(),
  action: z.enum([
    'removed',
    'would_remove',
    'kept_unmanaged',
    'remove_failed',
  ]),
  hint: z.string().optional(),
})
export const SkillsActionTargetSchema = z.object({
  ...SkillTargetIdentityShape,
  tool: z.string(),
  scope: z.string(),
  path: z.string().nullable(),
  folder_path: z.string().nullable(),
  action: z.enum([
    'installed',
    'updated',
    'update_recommended',
    'unchanged',
    'removed',
    'not_installed',
    'skipped_unmanaged',
    'failed',
    'skipped',
  ]),
  update_command: z.string().optional(),
  code: z.string().optional(),
  hint: z.string().optional(),
  legacy_rule: SkillLegacyActionSchema.optional(),
})
export const SkillsActionDataSchema = z.object({
  dry_run: z.boolean(),
  targets: z.array(SkillsActionTargetSchema),
})

export const SkillAutoUpdateTargetSchema = SkillsActionTargetSchema.extend({
  path: z.string(),
  folder_path: z.string(),
  scope: z.enum(['user', 'project']),
  action: z.enum(['updated', 'update_recommended']),
  installed_version: z.number().nullable(),
  bundled_version: z.number(),
})
export const SkillAutoUpdateDataSchema = z.object({
  targets: z.array(SkillAutoUpdateTargetSchema),
})
export const SkillAutoUpdateContainerSchema = z.object({
  skills: z
    .object({ auto_update: SkillAutoUpdateDataSchema.optional() })
    .optional(),
})

export async function skillFolderSha256(
  files: ReadonlyArray<{ path: string; sha256: string }>,
): Promise<string> {
  const lines = files.map((file) => `${file.path}\0${file.sha256}\n`).sort()
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(lines.join('')),
  )
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

export const SkillPublishFormSchema = z.object({
  container_id: stringId.optional(),
  skill_id: stringId.optional(),
  source: z.string().min(1).max(2048).optional(),
  follow: z.enum(['follow', 'pin']).optional(),
})

export const SkillSourceSchema = z.object({
  repository: stringId,
  path: z.string(),
  ref: z.string().nullable(),
  commit: stringId,
  url,
  follows: z.boolean().optional(),
})
export type SkillSource = z.infer<typeof SkillSourceSchema>
export type SkillPublishForm = z.infer<typeof SkillPublishFormSchema>

const skillPageUrl = url.describe(
  'The skill page in the skills menu, https://<app>/skills/<id>. A skill never opens as a file.',
)

export const SkillPublishResponseSchema = z.object({
  id: stringId,
  name: stringId,
  url: skillPageUrl,
  version_id: stringId,
  version_number: z.number().int().positive(),
  folder_sha256: stringId,
  visibility: VisibilitySchema,
  created: z.boolean(),
  changed: z.boolean(),
  source: SkillSourceSchema.nullable(),
  stopped_following: z.boolean(),
})
export type SkillPublishResponse = z.infer<typeof SkillPublishResponseSchema>

const SkillVersionNumberSchema = z.coerce.number().int().positive()

export const SkillGetQuerySchema = z.object({
  version: SkillVersionNumberSchema.optional(),
  choice: z.enum(['default', 'chosen']).optional(),
})

export const SkillDefaultQuerySchema = z.object({
  project_id: stringId.optional(),
  artifact_id: ArtifactIdSchema.optional(),
  name: z.string().min(1).max(200).optional(),
  none: z.literal('1').optional(),
  workspace_default: z.literal('1').optional(),
})

export const SkillFileParamsSchema = z.object({
  id: ArtifactIdSchema,
  '*': stringId,
})

const SkillFileEntrySchema = z.object({
  path: stringId,
  sha256: stringId,
  size: z.number().int().nonnegative(),
  executable: z.literal(true).optional(),
})

export const SkillGetResponseSchema = z.object({
  id: ArtifactIdSchema,
  name: stringId,
  description: stringId,
  url: skillPageUrl,
  version: z.object({
    id: stringId,
    number: z.number().int().positive(),
    folder_sha256: stringId,
    source_url: url.nullable(),
  }),
  skill_md: z.string(),
  scripts_approved: z.boolean(),
  files: z.array(SkillFileEntrySchema),
  following: z
    .object({
      waiting_commit: stringId.nullable().optional(),
      waiting_scripts: z.array(stringId).optional(),
      rolled_back_commit: stringId.nullable(),
      follows: z.boolean().optional(),
      newer_commit: stringId.nullable().optional(),
    })
    .nullable()
    .optional(),
})
export type SkillGetResponse = z.infer<typeof SkillGetResponseSchema>

export const SkillCandidateSchema = z.object({
  id: ArtifactIdSchema,
  name: stringId,
  title: z.string().optional(),
  description: z.string(),
})
export type SkillCandidate = z.infer<typeof SkillCandidateSchema>

export const SkillSourceChangeRequestSchema = z.union([
  z.object({ follows: z.boolean() }),
  z.object({ update: z.literal('newer-commit') }),
])
export type SkillSourceChangeRequest = z.infer<
  typeof SkillSourceChangeRequestSchema
>

export const SkillSourceChangeResponseSchema = z.object({
  follows: z.boolean().optional(),
  version_number: z.number().int().positive().optional(),
  commit: stringId.optional(),
})
export type SkillSourceChangeResponse = z.infer<
  typeof SkillSourceChangeResponseSchema
>

export const SkillChoiceSourceSchema = z.enum([
  'requested',
  'artifact',
  'project',
  'user',
  'workspace',
])
export type SkillChoiceSource = z.infer<typeof SkillChoiceSourceSchema>

export const SkillDefaultResponseSchema = z.object({
  source: SkillChoiceSourceSchema.nullable(),
  skill: z.object({ id: ArtifactIdSchema, name: stringId }).nullable(),
  candidates: z.array(SkillCandidateSchema).optional(),
  more_candidates: z.boolean().optional(),
  name_match: z
    .enum(['none', 'many'])
    .optional()
    .describe(
      'Present when a skill was asked for by name or title: none when no skill matches it, many when several do. candidates then lists the skills to ask the user about.',
    ),
})
export type SkillDefaultResponse = z.infer<typeof SkillDefaultResponseSchema>

const SkillListProjectSchema = z.object({ id: stringId, name: stringId })

const SkillListRefSchema = z.object({
  id: ArtifactIdSchema,
  name: stringId,
  title: stringId,
})

export const SkillAudienceSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('workspace') }),
    z.object({
      kind: z.literal('project'),
      project: SkillListProjectSchema.nullable(),
    }),
    z.object({ kind: z.literal('people') }),
    z.object({ kind: z.literal('only_owner'), mine: z.boolean() }),
  ])
  .describe(
    'Who can use the skill: everyone in the workspace, the members of a project (null when you cannot see the project), specific people, or only the person who published it. A skill is never shared by link.',
  )
export type SkillAudience = z.infer<typeof SkillAudienceSchema>

export const SkillDefaultPlaceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('workspace') }),
  z.object({ kind: z.literal('user') }),
  z.object({ kind: z.literal('project'), project: SkillListProjectSchema }),
])
export type SkillDefaultPlace = z.infer<typeof SkillDefaultPlaceSchema>

export const SkillListEntrySchema = SkillListRefSchema.extend({
  description: z.string(),
  url: skillPageUrl,
  version: z.number().int().positive(),
  updated_at: stringId,
  audience: SkillAudienceSchema,
  defaults: z
    .array(SkillDefaultPlaceSchema)
    .describe(
      'Where the skill is the default: the workspace, your own, and the projects you can see.',
    ),
  made_count: z
    .number()
    .int()
    .nonnegative()
    .describe('Files made with the skill that you can open.'),
  has_scripts: z.boolean(),
  mine: z.boolean().describe('You published the skill.'),
})
export type SkillListEntry = z.infer<typeof SkillListEntrySchema>

export const SkillDefaultLevelSchema = z.enum(['project', 'user', 'workspace'])
export type SkillDefaultLevel = z.infer<typeof SkillDefaultLevelSchema>

export const SkillDefaultChainSchema = z
  .object({
    project: SkillListRefSchema.nullable(),
    user: SkillListRefSchema.nullable(),
    workspace: SkillListRefSchema.nullable(),
    effective: SkillDefaultLevelSchema.nullable(),
  })
  .describe(
    "The defaults your AI looks through, in order: the destination project's, your own, then the workspace's. Only skills you can open count. effective names the level that applies, null when there is none. Without a destination project, project is null.",
  )
export type SkillDefaultChain = z.infer<typeof SkillDefaultChainSchema>

export const SkillDefaultChainQuerySchema = z.object({
  project_id: stringId.optional(),
})

export const SkillDefaultChainResponseSchema = SkillDefaultChainSchema.extend({
  destination: SkillListProjectSchema.nullable().describe(
    'The project the chain is for, null for a post outside a project.',
  ),
})
export type SkillDefaultChainResponse = z.infer<
  typeof SkillDefaultChainResponseSchema
>

export const SkillOfficialEntrySchema = z.object({
  id: stringId.describe(
    'Pass it as the skill to skill get or skill default set, or as its name.',
  ),
  title: stringId,
  description: z.string(),
  skill_id: ArtifactIdSchema.nullable().describe(
    "The workspace's skill for it, null until someone first reads it or makes it a default, which adds it.",
  ),
})
export type SkillOfficialEntry = z.infer<typeof SkillOfficialEntrySchema>

export const SkillListResponseSchema = z.object({
  skills: z.array(SkillListEntrySchema),
  default_chain: SkillDefaultChainSchema,
  officials: z
    .array(SkillOfficialEntrySchema)
    .optional()
    .describe(
      'The official skills, always available in every workspace, whether or not it has added them yet.',
    ),
})
export type SkillListResponse = z.infer<typeof SkillListResponseSchema>

export const SkillMadeArtifactSchema = z.object({
  id: ArtifactIdSchema,
  title: stringId,
  url,
  made_at: stringId,
  made_by: z.string().nullable(),
  skill_version: z.number().int().positive(),
})
export type SkillMadeArtifact = z.infer<typeof SkillMadeArtifactSchema>

export const SkillAskSchema = z.object({
  prompt: stringId,
  when: stringId,
})
export type SkillAsk = z.infer<typeof SkillAskSchema>

export const SkillShowResponseSchema = z.object({
  skill: SkillListEntrySchema,
  default_chain: SkillDefaultChainSchema,
  asks: z
    .array(SkillAskSchema)
    .describe('Instructions to give your AI to make a file with this skill.'),
  made: z
    .array(SkillMadeArtifactSchema)
    .describe('The latest files made with the skill that you can open.'),
})
export type SkillShowResponse = z.infer<typeof SkillShowResponseSchema>

export const SkillDefaultSetRequestSchema = z.object({
  project_id: stringId.optional(),
  workspace: z.literal(true).optional(),
  skill_id: ArtifactIdSchema.nullable(),
})
export type SkillDefaultSetRequest = z.infer<
  typeof SkillDefaultSetRequestSchema
>

export const SkillDefaultSetResponseSchema = z.object({
  project_id: stringId.nullable(),
  workspace: z.boolean().optional(),
  skill: z.object({ id: ArtifactIdSchema, name: stringId }).nullable(),
})
export type SkillDefaultSetResponse = z.infer<
  typeof SkillDefaultSetResponseSchema
>

export const SkillPersonSchema = z.object({
  id: stringId,
  name: z.string().nullable(),
  email: z.string(),
  kind: z.enum(['human', 'bot']),
})
export type SkillPerson = z.infer<typeof SkillPersonSchema>

export const SkillMaintainersResponseSchema = z
  .object({
    skill: z.object({ id: ArtifactIdSchema, name: z.string() }),
    owner: SkillPersonSchema,
    maintainers: z.array(SkillPersonSchema.extend({ added_at: stringId })),
    can_manage: z
      .boolean()
      .describe(
        'You may add and remove maintainers and transfer the skill: you own it or administer its workspace.',
      ),
  })
  .describe(
    "Who may update the skill: its owner, its maintainers, and the workspace's admins, who are not listed.",
  )
export type SkillMaintainersResponse = z.infer<
  typeof SkillMaintainersResponseSchema
>

export const SkillMaintainerChangeRequestSchema = z.union([
  z.object({ add: stringId }),
  z.object({ remove: stringId }),
])
export type SkillMaintainerChangeRequest = z.infer<
  typeof SkillMaintainerChangeRequestSchema
>

export const SkillMaintainerChangeResponseSchema =
  SkillMaintainersResponseSchema.extend({
    changed: z
      .boolean()
      .describe(
        'false when the person already was, or already was not, a maintainer.',
      ),
    person: SkillPersonSchema.nullable().describe(
      'The person added or removed; null when removing someone who is not a maintainer.',
    ),
  })
export type SkillMaintainerChangeResponse = z.infer<
  typeof SkillMaintainerChangeResponseSchema
>

export const SkillTransferRequestSchema = z.object({
  to: stringId.describe('Email or user ID of the new owner.'),
  keep_previous: z
    .boolean()
    .optional()
    .describe('Keep the previous owner as a maintainer. Defaults to true.'),
})
export type SkillTransferRequest = z.infer<typeof SkillTransferRequestSchema>

export const SkillTransferResponseSchema =
  SkillMaintainersResponseSchema.extend({
    changed: z
      .boolean()
      .describe('false when the person already owns the skill.'),
    previous_owner: SkillPersonSchema,
    kept_previous: z
      .boolean()
      .describe('The previous owner is now one of the maintainers.'),
  })
export type SkillTransferResponse = z.infer<typeof SkillTransferResponseSchema>

export const SkillRestoreRequestSchema = z.object({
  version: z
    .number()
    .int()
    .positive()
    .describe('Number of the version whose files to put back.'),
})
export type SkillRestoreRequest = z.infer<typeof SkillRestoreRequestSchema>

export const SkillRestoreResponseSchema = z.object({
  id: stringId,
  name: stringId,
  url: skillPageUrl,
  version_id: stringId,
  version_number: z
    .number()
    .int()
    .positive()
    .describe(
      'The new version that holds the restored files, or the current version when nothing changed.',
    ),
  folder_sha256: stringId,
  restored_from: z.number().int().positive(),
  changed: z
    .boolean()
    .describe(
      'false when the current version already has these files: no version was added.',
    ),
  source: SkillSourceSchema.nullable().describe(
    'The GitHub folder the skill updates from, null when it has none.',
  ),
  stopped_following: z
    .boolean()
    .describe(
      'The skill followed GitHub and is now pinned, so its next commit does not replace the restored files.',
    ),
})
export type SkillRestoreResponse = z.infer<typeof SkillRestoreResponseSchema>

export const SkillCopyRequestSchema = z.object({
  project_id: stringId
    .optional()
    .describe(
      'Project to put the copy in. Without it, the copy goes to your own space, where only you can open it.',
    ),
})
export type SkillCopyRequest = z.infer<typeof SkillCopyRequestSchema>

export const SkillCopyResponseSchema = z.object({
  id: stringId,
  name: stringId,
  url: skillPageUrl,
  visibility: VisibilitySchema,
  version_id: stringId,
  version_number: z.number().int().positive(),
  folder_sha256: stringId,
  created: z
    .boolean()
    .describe(
      'false when you already had a copy of this skill there: that copy is returned and nothing is made.',
    ),
  copied_from: z
    .object({
      id: stringId,
      name: stringId,
      version_number: z.number().int().positive(),
    })
    .describe(
      'The skill and version the copy was made from. The copy does not receive its later versions.',
    ),
})
export type SkillCopyResponse = z.infer<typeof SkillCopyResponseSchema>
