import { API_ERROR_CODES, type ApiErrorCode } from '@artifactshare/contract'
import { expect, it } from 'vitest'
import { mapApiError } from './errors.js'
import type { ApiErrorOptions } from './types.js'

const CONTEXTS: readonly ApiErrorOptions[] = [
  {},
  { artifactTarget: true, operation: 'share' },
  { artifactTarget: true, operation: 'append' },
  { artifactTarget: true, operation: 'update' },
  { projectTarget: true },
  { editSettings: true },
]

const STATUSES = [400, 409] as const

const NO_DEDICATED_HANDLING = ['service_error', 'validation_failed'] as const

const CLI_ERROR_CODES_BY_API_CODE = {
  'access-changed': NO_DEDICATED_HANDLING,
  'access-request-unavailable': NO_DEDICATED_HANDLING,
  'appeal-cooldown': NO_DEDICATED_HANDLING,
  'bot-artifact-grant-unsupported': NO_DEDICATED_HANDLING,
  'bot-grant-role-invalid': NO_DEDICATED_HANDLING,
  'bot-grant-workspace-invalid': NO_DEDICATED_HANDLING,
  'bot-home-unavailable': NO_DEDICATED_HANDLING,
  'bot-stopped-grant-rejected': NO_DEDICATED_HANDLING,
  'bot-token-not-imported': NO_DEDICATED_HANDLING,
  'closed-thread': NO_DEDICATED_HANDLING,
  'commit-failed': NO_DEDICATED_HANDLING,
  conflict: NO_DEDICATED_HANDLING,
  'contributor-limit-exceeded': ['contributor_limit_exceeded'],
  cooldown: NO_DEDICATED_HANDLING,
  'copy-forbidden': [
    'artifact_kind_mismatch',
    'service_error',
    'validation_failed',
  ],
  'delete-failed': NO_DEDICATED_HANDLING,
  'duplicate-path': NO_DEDICATED_HANDLING,
  'email-unverified': NO_DEDICATED_HANDLING,
  'expected-version-required': [
    'expected_version_required',
    'service_error',
    'validation_failed',
  ],
  'feature-disabled': ['feature_disabled'],
  'file-too-large': ['file_too_large'],
  forbidden: ['forbidden'],
  'grant-target-invalid': NO_DEDICATED_HANDLING,
  'id-exhausted': NO_DEDICATED_HANDLING,
  'invalid-action': NO_DEDICATED_HANDLING,
  'invalid-appeal': NO_DEDICATED_HANDLING,
  'invalid-artifact-kind': ['validation_failed'],
  'invalid-comment': ['validation_failed'],
  'invalid-comment-anchor': NO_DEDICATED_HANDLING,
  'invalid-comment-body': NO_DEDICATED_HANDLING,
  'invalid-container': ['project_not_found'],
  'invalid-cursor': NO_DEDICATED_HANDLING,
  'invalid-destination': ['invalid_destination'],
  'invalid-form-data': ['validation_failed'],
  'invalid-grants': ['validation_failed'],
  'invalid-include': NO_DEDICATED_HANDLING,
  'invalid-key': ['validation_failed'],
  'invalid-limit': NO_DEDICATED_HANDLING,
  'invalid-lookup-body': NO_DEDICATED_HANDLING,
  'invalid-offset': NO_DEDICATED_HANDLING,
  'invalid-page': NO_DEDICATED_HANDLING,
  'invalid-patch': NO_DEDICATED_HANDLING,
  'invalid-path': ['validation_failed'],
  'invalid-query': NO_DEDICATED_HANDLING,
  'invalid-request': NO_DEDICATED_HANDLING,
  'invalid-save-body': NO_DEDICATED_HANDLING,
  'invalid-skill': ['invalid_skill'],
  'invalid-suggestion-body': NO_DEDICATED_HANDLING,
  'invalid-title-override': NO_DEDICATED_HANDLING,
  'invalid-user-code': NO_DEDICATED_HANDLING,
  'invalid-version-id': NO_DEDICATED_HANDLING,
  'invalid-visibility': ['validation_failed'],
  'key-conflict': ['key_conflict'],
  'key-kind-mismatch': ['key_kind_mismatch'],
  'key-target-moved': ['key_target_moved'],
  'key-visibility-mismatch': NO_DEDICATED_HANDLING,
  'link-expiry-invalid': ['link_expiry_invalid'],
  'link-publish-rate-limited': ['link_publish_rate_limited'],
  'link-sharing-disabled': ['link_sharing_disabled'],
  'location-changed': NO_DEDICATED_HANDLING,
  maintenance: ['maintenance', 'validation_failed'],
  'message-not-found': ['message_not_found'],
  'method-not-allowed': NO_DEDICATED_HANDLING,
  'missing-entrypoint': ['validation_failed'],
  'missing-file': ['validation_failed'],
  'non-html-source': NO_DEDICATED_HANDLING,
  'not-empty': NO_DEDICATED_HANDLING,
  'not-found': ['service_error', 'target_not_found', 'validation_failed'],
  'not-suspended': NO_DEDICATED_HANDLING,
  'path-too-deep': NO_DEDICATED_HANDLING,
  'path-too-long': NO_DEDICATED_HANDLING,
  'project-archived': [
    'project_archived',
    'service_error',
    'validation_failed',
  ],
  'project-has-agent-credentials': NO_DEDICATED_HANDLING,
  'project-limit-reached': ['project_limit_reached'],
  'project-name-conflict': ['project_name_conflict'],
  'quota-exceeded': ['storage_limit_exceeded'],
  'quote-not-found': ['quote_not_found'],
  'quote-on-reply': NO_DEDICATED_HANDLING,
  'quote-unsupported': ['quote_unsupported'],
  'rate-limited': ['rate_limited'],
  'removed-endpoint': NO_DEDICATED_HANDLING,
  'requester-email-unverified': NO_DEDICATED_HANDLING,
  'scope-denied': NO_DEDICATED_HANDLING,
  search_capacity_exceeded: NO_DEDICATED_HANDLING,
  search_daily_limit_exceeded: ['search_daily_limit_exceeded'],
  'self-upload-disabled': ['self_upload_disabled'],
  'service-error': NO_DEDICATED_HANDLING,
  'service-unavailable': NO_DEDICATED_HANDLING,
  'skill-file-hash-mismatch': ['skill_hash_mismatch'],
  'skill-file-not-found': ['skill_file_not_found'],
  'skill-not-approved': ['skill_not_approved'],
  'skill-not-in-workspace': ['skill_not_in_workspace'],
  'skill-not-shared-with-project': ['skill_not_shared_with_project'],
  'skill-not-shared-with-workspace': ['skill_not_shared_with_workspace'],
  'skill-has-no-source': ['service_error', 'validation_failed'],
  'skill-link-unavailable': ['validation_failed'],
  'skill-source-invalid': ['skill_source_invalid'],
  'skill-source-unavailable': ['skill_source_unavailable'],
  skill_maintainer_cannot_open: ['skill_maintainer_cannot_open'],
  skill_maintainer_not_found: ['skill_maintainer_not_found'],
  skill_recipient_cannot_open: ['skill_recipient_cannot_open'],
  skill_recipient_needs_project: ['skill_recipient_needs_project'],
  skill_name_taken: ['skill_name_taken'],
  skill_recipient_not_found: ['skill_recipient_not_found'],
  skill_version_not_found: ['skill_version_not_found'],
  skill_write_forbidden: ['skill_write_forbidden'],
  'source-unavailable': [
    'service_error',
    'source_unavailable',
    'validation_failed',
  ],
  'storage-failed': NO_DEDICATED_HANDLING,
  'suggestions-unavailable': NO_DEDICATED_HANDLING,
  'thread-capacity': ['thread_capacity'],
  'thread-not-found': ['thread_not_found'],
  'thread-resolved': ['thread_resolved'],
  'title-too-long': NO_DEDICATED_HANDLING,
  'too-large': ['file_too_large'],
  'too-many-files': ['file_count_exceeded'],
  'too-many-grants': ['service_error', 'too_many_grants', 'validation_failed'],
  'too-many-parts': ['validation_failed'],
  unauthorized: NO_DEDICATED_HANDLING,
  unexpected: NO_DEDICATED_HANDLING,
  'unknown-artifact-kind': ['validation_failed'],
  'unknown-purpose': NO_DEDICATED_HANDLING,
  'unsafe-export-asset': NO_DEDICATED_HANDLING,
  'unsupported-kind': [
    'service_error',
    'unsupported_kind',
    'validation_failed',
  ],
  'unsupported-type': ['validation_failed'],
  'validation-failed': NO_DEDICATED_HANDLING,
  validation_failed: NO_DEDICATED_HANDLING,
  'version-removed': ['service_error', 'validation_failed', 'version_removed'],
  version_conflict: ['service_error', 'validation_failed', 'version_conflict'],
  'workspace-access-revoked': ['workspace_access_revoked'],
  'workspace-missing': NO_DEDICATED_HANDLING,
  'workspace-unavailable': ['validation_failed', 'workspace_unavailable'],
} as const satisfies Record<ApiErrorCode, readonly string[]>

function cliErrorCodesFor(code: ApiErrorCode): readonly string[] {
  const seen = new Set<string>()
  for (const status of STATUSES)
    for (const context of CONTEXTS)
      seen.add(
        mapApiError(status, { error: { code, message: 'Server.' } }, context)
          .code,
      )
  return [...seen].sort()
}

it.each(API_ERROR_CODES)('maps the %s API error code', (code) => {
  expect(cliErrorCodesFor(code)).toEqual(CLI_ERROR_CODES_BY_API_CODE[code])
})

it('falls back to service_error for a code this CLI does not know', () => {
  const error = mapApiError(
    409,
    { error: { code: 'brand-new-server-code', message: 'Server.' } },
    { artifactTarget: true, operation: 'share' },
  )
  expect(error.code).toBe('service_error')
  expect(error.details).toMatchObject({
    status: 409,
    api_code: 'brand-new-server-code',
  })
})
