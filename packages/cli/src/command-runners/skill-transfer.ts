import { SkillTransferResponseSchema } from '@artifactshare/contract'
import { apiPost } from '../api.js'
import { serviceError, validationError } from '../errors.js'
import { writeFailure, writeSuccess } from '../output.js'
import { resolveArtifactId, targetResolutionError } from '../shared.js'
import type { OutputMode, ParsedArgs } from '../types.js'
import { isContract } from '../validators.js'
import { withAuthenticatedClient } from './authenticated-client.js'

const USAGE =
  'Run skill transfer <skill> --to <email or user ID>, and add --no-keep to drop the previous owner from the maintainers.'

export async function runSkillTransfer(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill transfer'
  const [target, ...extra] = parsed.positionals
  const to = parsed.options.to
  if (!target)
    return writeFailure(
      command,
      validationError('Skill is required.', USAGE),
      mode,
    )
  if (extra.length > 0)
    return writeFailure(
      command,
      validationError('skill transfer takes only the skill.', USAGE),
      mode,
    )
  if (typeof to !== 'string' || to.trim() === '')
    return writeFailure(
      command,
      validationError(
        'Pass the email or user ID of the new owner with --to.',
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
      rerun: () => runSkillTransfer(parsed, mode, true),
      isRetry,
    },
  })
  if (!client) return
  const result = await client.run(async (call) => {
    const sent = await apiPost(
      `/api/cli/skills/${encodeURIComponent(skillId)}/owner`,
      call.token,
      { to: to.trim(), keep_previous: parsed.options.noKeep !== true },
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    if (sent.error) return sent
    if (!isContract(SkillTransferResponseSchema, sent.body))
      return {
        error: serviceError('The server answered without the new owner.'),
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
