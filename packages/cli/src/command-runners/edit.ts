import {
  CliEditResponseSchema,
  type CliEditResponse,
} from '@artifactshare/contract'
import { apiPost } from '../api.js'
import { EDIT_OPTIONS, parseCommandOptions } from '../command-options.js'
import { serviceError } from '../errors.js'
import { writeFailure, writeSuccess } from '../output.js'
import type { OutputMode, ParsedArgs } from '../types.js'
import { parseArtifactTarget } from '../shared.js'
import { withAuthenticatedClient } from './authenticated-client.js'

export async function runEdit(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'edit'
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL to edit.',
  )
  if (target.error) return writeFailure(command, target.error, mode)

  const payload = parseCommandOptions(EDIT_OPTIONS, parsed.options)
  if (payload.error) return writeFailure(command, payload.error, mode)

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
  })
  if (!client) return

  const result = await client.run(async (call) => {
    const edited = await apiPost(
      `/api/cli/shareables/${encodeURIComponent(target.artifactId)}/edit`,
      call.token,
      payload.value,
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true, editSettings: true },
    )
    return edited.error ? { error: edited.error } : { data: edited.body }
  })
  if (result.error) return await result.recover()

  const data = parseEditData(result.data)
  if (!data) {
    return writeFailure(
      command,
      serviceError(
        'Edit succeeded but the response did not include edit data.',
      ),
      mode,
    )
  }
  writeSuccess(command, data, mode)
}

function parseEditData(body: unknown): CliEditResponse | null {
  const result = CliEditResponseSchema.safeParse(body)
  if (!result.success) return null
  return {
    ...result.data,
    artifact: {
      ...result.data.artifact,
      url: result.data.artifact.url ?? null,
    },
    share: {
      ...result.data.share,
      link_expires_at: result.data.share.link_expires_at ?? null,
    },
  }
}
