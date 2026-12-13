import {
  SkillMaintainerChangeResponseSchema,
  SkillMaintainersResponseSchema,
} from '@artifactshare/contract'
import { apiGet, apiPost } from '../api.js'
import { serviceError, validationError } from '../errors.js'
import { writeFailure, writeSuccess } from '../output.js'
import { resolveArtifactId, targetResolutionError } from '../shared.js'
import type { OutputMode, ParsedArgs } from '../types.js'
import { isContract } from '../validators.js'
import { withAuthenticatedClient } from './authenticated-client.js'

const USAGE =
  'Run skill maintainers list <skill>, skill maintainers add <skill> <email or user ID>, or skill maintainers remove <skill> <email or user ID>.'

export async function runSkillMaintainers(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill maintainers'
  const [action, target, person, ...extra] = parsed.positionals
  if (action !== 'list' && action !== 'add' && action !== 'remove')
    return writeFailure(
      command,
      validationError('Say list, add, or remove.', USAGE),
      mode,
    )
  if (!target)
    return writeFailure(
      command,
      validationError('Skill is required.', USAGE),
      mode,
    )
  if (extra.length > 0 || (action === 'list') !== (person === undefined))
    return writeFailure(
      command,
      validationError(
        action === 'list'
          ? 'skill maintainers list takes only the skill.'
          : 'Pass the email or user ID of one person or bot after the skill.',
        USAGE,
      ),
      mode,
    )
  const skillId = resolveArtifactId(target)
  if (!skillId)
    return writeFailure(command, targetResolutionError(target, command), mode)
  const path = `/api/cli/skills/${encodeURIComponent(skillId)}/maintainers`
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: {
      rerun: () => runSkillMaintainers(parsed, mode, true),
      isRetry,
    },
  })
  if (!client) return
  const result = await client.run(async (call) => {
    const errors = { ...call.errors, artifactTarget: true }
    if (action === 'list' || person === undefined) {
      const listed = await apiGet(
        path,
        call.token,
        parsed.options,
        call.init,
        errors,
      )
      if (listed.error) return listed
      if (!isContract(SkillMaintainersResponseSchema, listed.body))
        return {
          error: serviceError('The server answered without the maintainers.'),
        }
      return { data: listed.body }
    }
    const changed = await apiPost(
      path,
      call.token,
      action === 'add' ? { add: person } : { remove: person },
      parsed.options,
      call.init,
      errors,
    )
    if (changed.error) return changed
    if (!isContract(SkillMaintainerChangeResponseSchema, changed.body))
      return {
        error: serviceError('The server answered without the maintainers.'),
      }
    return { data: { action, ...changed.body } }
  })
  if (result.error) {
    if (result.error.code === 'network_failed')
      return writeFailure(command, result.error, mode)
    return await result.recover()
  }
  return writeSuccess(command, result.data, mode)
}
