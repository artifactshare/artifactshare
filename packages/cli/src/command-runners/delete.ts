import type { OutputMode, ParsedArgs } from '../types.js'
import { apiDelete } from '../api.js'
import { serviceError } from '../errors.js'
import { deleteSuccessFields, writeFailure, writeSuccess } from '../output.js'
import { parseArtifactTarget } from '../shared.js'
import { withAuthenticatedClient } from './authenticated-client.js'

export async function runDelete(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'delete'
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL to delete.',
  )
  if (target.error) return writeFailure(command, target.error, mode)
  const artifactId = target.artifactId

  const authenticated = await withAuthenticatedClient(parsed.options)
  if (authenticated.error)
    return writeFailure(command, authenticated.error, mode)

  const result = await authenticated.client.run(async (call) => {
    const deleted = await apiDelete(
      `/api/cli/artifacts/${encodeURIComponent(artifactId)}`,
      call.token,
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    return deleted.error ? { error: deleted.error } : { data: deleted.body }
  })
  if (result.error) return writeFailure(command, result.error, mode)
  const body = result.data
  if (!deleteSuccessFields(body)) {
    return writeFailure(
      command,
      serviceError(
        'Delete succeeded but the response did not include deletion metadata.',
      ),
      mode,
    )
  }
  return writeSuccess(command, body, mode)
}
