export type RequestFailure =
  | {
      status: number
      code: string | undefined
      details?: Record<string, unknown>
    }
  | 'offline'

export async function sendJson(
  url: string,
  method: 'POST' | 'PATCH',
  body: unknown,
): Promise<RequestFailure | null> {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null)
  if (!response) return 'offline'
  if (response.ok) return null
  return failureOf(response.status, await response.json().catch(() => null))
}

function failureOf(status: number, body: unknown): RequestFailure {
  const error = (body as { error?: unknown } | null)?.error
  if (typeof error === 'string') return { status, code: error }
  if (!error || typeof error !== 'object') return { status, code: undefined }
  const { code, details } = error as { code?: unknown; details?: unknown }
  return {
    status,
    code: typeof code === 'string' ? code : undefined,
    ...(details && typeof details === 'object'
      ? { details: details as Record<string, unknown> }
      : {}),
  }
}
