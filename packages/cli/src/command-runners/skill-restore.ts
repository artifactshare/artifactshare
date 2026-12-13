import { SkillRestoreResponseSchema } from '@artifactshare/contract'
import { apiPost } from '../api.js'
import { serviceError, validationError } from '../errors.js'
import { writeFailure, writeSuccess } from '../output.js'
import { resolveArtifactId, targetResolutionError } from '../shared.js'
import type { OutputMode, ParsedArgs } from '../types.js'
import { isContract } from '../validators.js'
import { withAuthenticatedClient } from './authenticated-client.js'

const USAGE =
  'Run skill restore <skill> --skill-version <n>, with a version number from the skill page or skill get --skill-version <n>.'

export async function runSkillRestore(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill restore'
  const [target, ...extra] = parsed.positionals
  const version = parsed.options.skillVersion
  if (!target)
    return writeFailure(
      command,
      validationError('Skill is required.', USAGE),
      mode,
    )
  if (extra.length > 0)
    return writeFailure(
      command,
      validationError('skill restore takes only the skill.', USAGE),
      mode,
    )
  if (typeof version !== 'string' || !/^[1-9][0-9]*$/u.test(version))
    return writeFailure(
      command,
      validationError(
        'Pass the version number to restore with --skill-version.',
        USAGE,
      ),
      mode,
    )
  const skillId = resolveArtifactId(target)
  if (!skillId)
    return writeFailure(command, targetResolutionError(target, command), mode)
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: {
      rerun: () => runSkillRestore(parsed, mode, true),
      isRetry,
    },
  })
  if (!client) return
  const result = await client.run(async (call) => {
    const sent = await apiPost(
      `/api/cli/skills/${encodeURIComponent(skillId)}/restore`,
      call.token,
      { version: Number(version) },
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    if (sent.error) return sent
    if (!isContract(SkillRestoreResponseSchema, sent.body))
      return {
        error: serviceError('The server answered without the new version.'),
      }
    return { data: sent.body }
  })
  if (result.error) {
    if (result.error.code === 'network_failed')
      return writeFailure(command, result.error, mode)
    return await result.recover()
  }
  return writeSuccess(command, result.data, mode)
}
