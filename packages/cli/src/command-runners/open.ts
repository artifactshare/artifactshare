import { agentDownloadCommand } from '../constants.js'
import type { OpenData, OutputMode, ParsedArgs } from '../types.js'
import { writeFailure, writeSuccess } from '../output.js'
import { parseArtifactTarget } from '../shared.js'
import { fetchArtifact } from './artifacts-get.js'
import { withAuthenticatedClient } from './authenticated-client.js'
import { ensureSkills } from './skills.js'

export async function runOpen(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'open'
  const skills = await ensureSkills(
    {
      ...parsed,
      options: {
        ...parsed.options,
        tool: 'auto',
      },
    },
    mode,
    {
      command,
      autoUpdateUserManaged: true,
      skipBrokenUserSkills: true,
    },
  )
  if (!skills) return

  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL to read.',
  )
  if (target.error) return writeFailure(command, target.error, mode)

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: { rerun: () => runOpen(parsed, mode, true), isRetry },
  })
  if (!client) return

  const result = await client.run((call) =>
    fetchArtifact(call, parsed, {
      artifactId: target.artifactId,
      include: [],
      versionId: undefined,
      offset: undefined,
    }),
  )
  if (result.error) {
    if (result.error.code === 'unsupported_kind') {
      const data: OpenData = {
        skills,
        open: {
          kind: 'download_required',
          next_command: agentDownloadCommand(target.artifactId),
        },
      }
      return writeSuccess(command, data, mode)
    }
    if (result.error.code === 'auth_required') return await result.recover()
    return writeFailure(command, result.error, mode)
  }

  if (!('content' in result.data)) {
    const unsupported: OpenData = {
      skills,
      open: {
        kind: 'download_required',
        next_command: agentDownloadCommand(target.artifactId),
      },
    }
    return writeSuccess(command, unsupported, mode)
  }

  const data: OpenData = {
    skills,
    open: {
      kind: 'read',
      artifact: result.data,
    },
  }
  return writeSuccess(command, data, mode)
}
