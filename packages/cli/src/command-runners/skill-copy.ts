import { SkillCopyResponseSchema } from '@artifactshare/contract'
import { apiPost } from '../api.js'
import { serviceError, validationError } from '../errors.js'
import { writeFailure, writeSuccess } from '../output.js'
import { resolveArtifactId, targetResolutionError } from '../shared.js'
import type { OutputMode, ParsedArgs } from '../types.js'
import { isContract } from '../validators.js'
import { withAuthenticatedClient } from './authenticated-client.js'
import { resolveProjectTarget } from './projects.js'

const USAGE =
  'Run skill copy <skill>, with a skill ID or URL from skill list. Add --project <id|name> to put the copy in a project.'

export async function runSkillCopy(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill copy'
  const [target, ...extra] = parsed.positionals
  const { project } = parsed.options
  if (!target)
    return writeFailure(
      command,
      validationError('Skill is required.', USAGE),
      mode,
    )
  if (extra.length > 0)
    return writeFailure(
      command,
      validationError('skill copy takes only the skill.', USAGE),
      mode,
    )
  if (project !== undefined && (typeof project !== 'string' || project === ''))
    return writeFailure(
      command,
      validationError('Pass the project ID or name to --project.', USAGE),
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
      rerun: () => runSkillCopy(parsed, mode, true),
      isRetry,
    },
  })
  if (!client) return
  const result = await client.run(async (call) => {
    let projectId: string | undefined
    if (project !== undefined) {
      const found = await resolveProjectTarget(project, parsed.options, call)
      if (found.error) return { error: found.error }
      projectId = found.data
    }
    const sent = await apiPost(
      `/api/cli/skills/${encodeURIComponent(skillId)}/copy`,
      call.token,
      projectId === undefined ? {} : { project_id: projectId },
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    if (sent.error) return sent
    if (!isContract(SkillCopyResponseSchema, sent.body))
      return { error: serviceError('The server answered without the copy.') }
    return { data: sent.body }
  })
  if (result.error) {
    if (result.error.code === 'network_failed')
      return writeFailure(command, result.error, mode)
    return await result.recover()
  }
  return writeSuccess(command, result.data, mode)
}
