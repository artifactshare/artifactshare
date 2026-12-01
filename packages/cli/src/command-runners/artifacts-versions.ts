import { apiUrl, baseUrlOf, cliFetch, readJson } from '../api.js'
import {
  ARTIFACTS_VERSIONS_OPTIONS,
  parseCommandOptions,
} from '../command-options.js'
import { mapApiError, networkError, serviceError } from '../errors.js'
import {
  artifactVersionsSuccessFields,
  writeFailure,
  writeSuccess,
} from '../output.js'
import { parseArtifactTarget } from '../shared.js'
import type { OutputMode, ParsedArgs } from '../types.js'
import { withAuthenticatedClient } from './authenticated-client.js'

export async function runArtifactsVersions(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'artifacts versions'
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL to list versions.',
  )
  if (target.error) return writeFailure(command, target.error, mode)
  const options = parseCommandOptions(
    ARTIFACTS_VERSIONS_OPTIONS,
    parsed.options,
  )
  if (options.error) return writeFailure(command, options.error, mode)
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: {
      rerun: () => runArtifactsVersions(parsed, mode, true),
      isRetry,
      interactiveLogin: false,
    },
  })
  if (!client) return

  const url = apiUrl(
    `/api/cli/artifacts/${encodeURIComponent(target.artifactId)}/versions`,
    baseUrlOf(parsed.options),
  )
  if (options.value.cursor) url.searchParams.set('cursor', options.value.cursor)
  const result = await client.run(async (call) => {
    const response = await cliFetch(url, {
      headers: { Authorization: `Bearer ${call.token}` },
      ...call.init,
    })
    if ('networkError' in response)
      return { error: networkError(response.networkError) }
    const body = await readJson(response)
    if (!response.ok)
      return {
        error: mapApiError(response.status, body, {
          ...call.errors,
          artifactTarget: true,
        }),
      }
    if (!artifactVersionsSuccessFields(body))
      return {
        error: serviceError(
          'Versions response did not include history metadata.',
        ),
      }
    return { data: body }
  })
  if (result.error) return await result.recover()
  return writeSuccess(command, result.data, mode)
}
