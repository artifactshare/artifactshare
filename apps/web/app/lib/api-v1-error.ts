import { ERRORS, type ErrorCode } from '@artifactshare/contract/v1'

export function apiV1Error(
  code: ErrorCode,
  requestId: string,
  options?: { details?: Record<string, unknown>; headers?: HeadersInit },
): Response {
  const [status, message] = ERRORS[code]
  const headers = new Headers(options?.headers)
  headers.set('Cache-Control', 'private, no-store')
  headers.set('X-Request-Id', requestId)
  return Response.json(
    {
      error: {
        code,
        message,
        request_id: requestId,
        ...(options?.details && { details: options.details }),
      },
    },
    { status, headers },
  )
}
