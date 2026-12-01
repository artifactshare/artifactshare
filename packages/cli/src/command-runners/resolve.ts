import type { OutputMode, ParsedArgs } from '../types.js'
import { apiUrl, baseUrlOf, cliFetch, readJson } from '../api.js'
import {
  mapApiError,
  networkError,
  serviceError,
  validationError,
} from '../errors.js'
import { resolveSuccessFields, writeFailure, writeSuccess } from '../output.js'
import { withAuthenticatedClient } from './authenticated-client.js'

export async function runResolve(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'resolve'
  const value = parsed.positionals[0]?.trim()
  if (!value) {
    return writeFailure(
      command,
      validationError(
        'Resolve value is required.',
        'Pass a URL, ID, title, or project name to resolve.',
      ),
      mode,
    )
  }

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
  })
  if (!client) return

  const url = apiUrl('/api/cli/resolve', baseUrlOf(parsed.options))
  url.searchParams.set('q', value)
  const result = await client.run(async (call) => {
    const response = await cliFetch(url, {
      headers: { Authorization: `Bearer ${call.token}` },
      ...call.init,
    })
    if ('networkError' in response) {
      return { error: networkError(response.networkError) }
    }
    const body = await readJson(response)
    if (!response.ok) {
      return {
        error: mapApiError(response.status, body, { ...call.errors }),
      }
    }
    return { data: body }
  })
  if (result.error) return await result.recover()
  const body = result.data
  if (!resolveSuccessFields(body)) {
    return writeFailure(
      command,
      serviceError(
        'Resolve succeeded but the response did not include query, candidates, and has_more.',
      ),
      mode,
    )
  }
  return writeSuccess(command, body, mode)
}
