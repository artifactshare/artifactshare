import { readErrorTag } from '~/lib/api-errors'

export type RequestFailure =
  | { status: number; code: string | undefined }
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
  return { status: response.status, code: await readErrorTag(response) }
}
