import {
  CliMoveResponseSchema,
  type CliMoveResponse,
} from '@artifactshare/contract'
import { apiPost } from '../api.js'
import { MOVE_OPTIONS, parseCommandOptions } from '../command-options.js'
import { serviceError } from '../errors.js'
import { writeFailure, writeSuccess } from '../output.js'
import type { OutputMode, ParsedArgs } from '../types.js'
import { parseArtifactTarget } from '../shared.js'
import { withAuthenticatedClient } from './authenticated-client.js'

export async function runMove(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'move'
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL to move.',
  )
  if (target.error) return writeFailure(command, target.error, mode)

  const options = parseCommandOptions(MOVE_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
  })
  if (!client) return

  const result = await client.run(async (call) => {
    const moved = await apiPost(
      `/api/cli/shareables/${encodeURIComponent(target.artifactId)}/move`,
      call.token,
      options.value,
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    return moved.error ? { error: moved.error } : { data: moved.body }
  })
  if (result.error) return await result.recover()

  const data = parseMoveData(result.data)
  if (!data) {
    return writeFailure(
      command,
      serviceError(
        'Move succeeded but the response did not include move data.',
      ),
      mode,
    )
  }
  writeSuccess(command, data, mode)
}

function parseMoveData(body: unknown): CliMoveResponse | null {
  const result = CliMoveResponseSchema.safeParse(body)
  if (!result.success) return null
  return {
    ...result.data,
    artifact: {
      ...result.data.artifact,
      url: result.data.artifact.url ?? null,
    },
  }
}
