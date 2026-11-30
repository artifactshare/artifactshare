import { ARTIFACT_UPLOAD_LIMITS } from '~/lib/product-contracts'

export const MAX_CONTENT_BYTES = ARTIFACT_UPLOAD_LIMITS.totalBytes

export function grantMatchEmail(viewer: {
  email: string
  emailVerified: boolean
}): string | null {
  return viewer.emailVerified ? viewer.email.toLowerCase() : null
}
