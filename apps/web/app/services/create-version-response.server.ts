import type { CreateVersionResult } from '~/modules/publish'
import {
  errorResponse,
  quotaExceededResponse,
  workspaceAccessRevokedResponse,
  refusalResponse,
} from '~/lib/api-errors'
import { assertNever } from '~/lib/assert-never'

export function createVersionFailureResponse(
  result: Exclude<CreateVersionResult, { kind: 'ok' }>,
  copyForbidden: () => Response,
): Response {
  switch (result.kind) {
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'version-conflict':
      return errorResponse(
        'version_conflict',
        'The artifact changed before the update was committed.',
        409,
        { details: { current_version_id: result.currentVersionId } },
      )
    case 'copy-forbidden':
      return copyForbidden()
    case 'unsupported-type':
      return errorResponse(
        'unsupported-type',
        'Only `.html`, `.md`, `.pdf`, and `.mp4` files are supported for now.',
        415,
      )
    case 'invalid-path':
      return errorResponse(
        'invalid-path',
        'File name contains unsupported characters.',
        400,
      )
    case 'workspace-access-revoked':
      return workspaceAccessRevokedResponse()
    case 'too-large':
      return errorResponse('too-large', 'File is larger than 25 MB.', 413)
    case 'invalid-image':
      return errorResponse(result.code, result.message, 400)
    case 'quota-exceeded':
      return quotaExceededResponse()
    case 'storage-failed':
      return errorResponse(
        'storage-failed',
        'Could not save the file. Try again.',
        502,
      )
    case 'invalid-container':
      return errorResponse(
        'invalid-container',
        'Invalid upload destination.',
        400,
      )
    default: {
      return assertNever(result)
    }
  }
}
