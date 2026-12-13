export type RequestFailure =
  | {
      status: number
      code: string | undefined
      details?: Record<string, unknown>
    }
  | 'offline'

export type JsonReply = { ok: boolean; status: number; body: unknown }

function send(url: string, method: 'POST' | 'PATCH', body: unknown) {
  return fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null)
}

function readBody(response: Response): Promise<unknown> {
  return response.json().catch(() => null)
}

export async function requestJson(
  url: string,
  method: 'POST' | 'PATCH',
  body: unknown,
): Promise<JsonReply | 'offline'> {
  const response = await send(url, method, body)
  if (!response) return 'offline'
  return {
    ok: response.ok,
    status: response.status,
    body: await readBody(response),
  }
}

export async function sendJson(
  url: string,
  method: 'POST' | 'PATCH',
  body: unknown,
): Promise<RequestFailure | null> {
  const response = await send(url, method, body)
  if (!response) return 'offline'
  if (response.ok) return null
  return requestFailure({
    ok: false,
    status: response.status,
    body: await readBody(response),
  })
}

export function requestFailure({ status, body }: JsonReply): RequestFailure {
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
