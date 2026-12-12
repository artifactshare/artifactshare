import {
  SkillDefaultChainResponseSchema,
  SkillListResponseSchema,
  SkillShowResponseSchema,
} from '@artifactshare/contract'
import { apiGet } from '../api.js'
import { serviceError, validationError } from '../errors.js'
import { writeFailure, writeSuccess } from '../output.js'
import { resolveArtifactId, targetResolutionError } from '../shared.js'
import type { OutputMode, ParsedArgs } from '../types.js'
import { isContract } from '../validators.js'
import { withAuthenticatedClient } from './authenticated-client.js'
import { resolveProjectTarget } from './projects.js'

export async function runSkillList(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill list'
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: { rerun: () => runSkillList(parsed, mode, true), isRetry },
  })
  if (!client) return
  const result = await client.run(async (call) => {
    const listed = await apiGet(
      '/api/cli/skills',
      call.token,
      parsed.options,
      call.init,
      call.errors,
    )
    if (listed.error) return listed
    if (!isContract(SkillListResponseSchema, listed.body))
      return {
        error: serviceError('The server answered without the skill list.'),
      }
    return { data: listed.body }
  })
  if (result.error) {
    if (result.error.code === 'network_failed')
      return writeFailure(command, result.error, mode)
    return await result.recover()
  }
  return writeSuccess(command, result.data, mode)
}

export async function runSkillShow(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill show'
  const target = parsed.positionals[0]
  if (!target)
    return writeFailure(
      command,
      validationError(
        'Skill is required.',
        'Pass a skill ID or URL from skill list --json, such as skill show <skill-id>.',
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
    recovery: { rerun: () => runSkillShow(parsed, mode, true), isRetry },
  })
  if (!client) return
  const result = await client.run(async (call) => {
    const shown = await apiGet(
      `/api/cli/skills/${encodeURIComponent(skillId)}/details`,
      call.token,
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    if (shown.error) return shown
    if (!isContract(SkillShowResponseSchema, shown.body))
      return { error: serviceError('The server answered without the skill.') }
    return { data: shown.body }
  })
  if (result.error) {
    if (result.error.code === 'network_failed')
      return writeFailure(command, result.error, mode)
    return await result.recover()
  }
  return writeSuccess(command, result.data, mode)
}

export async function runSkillDefaultShow(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill default'
  const usage = 'Run skill default show [--project <project>].'
  if (parsed.positionals.length > 1)
    return writeFailure(
      command,
      validationError('skill default show takes no skill.', usage),
      mode,
    )
  if (parsed.options.workspace === true)
    return writeFailure(
      command,
      validationError(
        'skill default show takes --project, not --workspace.',
        usage,
      ),
      mode,
    )
  const project =
    typeof parsed.options.project === 'string'
      ? parsed.options.project
      : undefined
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: {
      rerun: () => runSkillDefaultShow(parsed, mode, true),
      isRetry,
    },
  })
  if (!client) return
  const result = await client.run(async (call) => {
    const projectId =
      project === undefined
        ? undefined
        : await resolveProjectTarget(project, parsed.options, call)
    if (projectId?.error) return projectId
    const query = projectId
      ? `?${new URLSearchParams({ project_id: projectId.data })}`
      : ''
    const shown = await apiGet(
      `/api/cli/skills/default/chain${query}`,
      call.token,
      parsed.options,
      call.init,
      { ...call.errors, projectTarget: true },
    )
    if (shown.error) return shown
    if (!isContract(SkillDefaultChainResponseSchema, shown.body))
      return {
        error: serviceError('The server answered without the default skills.'),
      }
    return { data: shown.body }
  })
  if (result.error) {
    if (result.error.code === 'network_failed')
      return writeFailure(command, result.error, mode)
    return await result.recover()
  }
  return writeSuccess(command, result.data, mode)
}
