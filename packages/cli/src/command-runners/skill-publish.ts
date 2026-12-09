import { SkillPublishResponseSchema } from '@artifactshare/contract'
import { apiUrl, baseUrlOf, cliFetch, readJson } from '../api.js'
import {
  mapApiError,
  networkError,
  projectAmbiguousError,
  projectNotFoundByNameError,
  serviceError,
  validationError,
} from '../errors.js'
import { createUploadForm, prepareUploadPayload } from '../files.js'
import { writeFailure, writeSuccess } from '../output.js'
import { resolveArtifactId, targetResolutionError } from '../shared.js'
import type { CliError, FetchInit, OutputMode, ParsedArgs } from '../types.js'
import { isContract } from '../validators.js'
import {
  withAuthenticatedClient,
  type AuthenticatedCall,
} from './authenticated-client.js'
import { fetchProjects } from './projects.js'

export async function runSkillPublish(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
  prepared?: Awaited<ReturnType<typeof prepareUploadPayload>>,
): Promise<void> {
  const command = 'skill publish'
  const folder = parsed.positionals[0]
  if (!folder) {
    return writeFailure(
      command,
      validationError(
        'Skill folder is required.',
        'Pass the folder that holds SKILL.md.',
      ),
      mode,
    )
  }
  const { project, to } = parsed.options
  if (project !== undefined && to !== undefined) {
    return writeFailure(
      command,
      validationError(
        'Pass --project or --to, not both.',
        'A new version stays where the skill already is; use --project only for a new skill.',
      ),
      mode,
    )
  }
  const skillId = to === undefined ? null : resolveArtifactId(to)
  if (to !== undefined && !skillId)
    return writeFailure(
      command,
      targetResolutionError(to, 'skill publish'),
      mode,
    )

  const upload = prepared ?? (await prepareUploadPayload(folder))
  if (upload.error) return writeFailure(command, upload.error, mode)
  if (upload.payload.kind !== 'static_site') {
    return writeFailure(
      command,
      validationError(
        'A skill is published from a folder.',
        'Pass the folder that holds SKILL.md, not a single file.',
      ),
      mode,
    )
  }

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: {
      rerun: () => runSkillPublish(parsed, mode, true, upload),
      isRetry,
    },
  })
  if (!client) return

  const published = await client.run(async (call) => {
    const form = await createUploadForm()
    for (const [name, value] of upload.payload.form) form.append(name, value)
    if (skillId) form.set('skill_id', skillId)
    if (project !== undefined) {
      const projectId = await resolveProjectId(project, parsed, call)
      if (projectId.error) return { error: projectId.error }
      form.set('container_id', projectId.data)
    }
    return await postSkill(
      baseUrlOf(parsed.options),
      form,
      skillId
        ? { ...call, errors: { ...call.errors, artifactTarget: true } }
        : call,
    )
  })
  if (published.error) {
    if (published.error.code === 'network_failed')
      return writeFailure(command, published.error, mode)
    return await published.recover()
  }

  const body = published.data
  return writeSuccess(
    command,
    {
      artifact: { id: body.id, url: body.url, kind: 'skill', name: body.name },
      version: {
        id: body.version_id,
        number: body.version_number,
        folder_sha256: body.folder_sha256,
      },
      result: { created: body.created },
      share: { visibility: body.visibility },
    },
    mode,
  )
}

async function postSkill(
  baseUrl: string,
  form: Awaited<ReturnType<typeof createUploadForm>>,
  call: AuthenticatedCall,
) {
  const response = await cliFetch(apiUrl('/api/cli/skills', baseUrl), {
    method: 'POST',
    headers: { Authorization: `Bearer ${call.token}` },
    body: form,
    ...call.init,
  } as FetchInit)
  if ('networkError' in response)
    return { error: networkError(response.networkError) }
  const body = await readJson(response)
  if (!response.ok)
    return { error: mapApiError(response.status, body, call.errors) }
  if (!isContract(SkillPublishResponseSchema, body))
    return {
      error: serviceError('The server answered without the published skill.'),
    }
  return { data: body }
}

async function resolveProjectId(
  project: string,
  parsed: ParsedArgs,
  call: AuthenticatedCall,
): Promise<{ data: string; error?: never } | { error: CliError }> {
  const listed = await fetchProjects(
    call.token,
    parsed.options,
    call.init,
    call.errors,
  )
  if (listed.error) return { error: listed.error }
  const byId = listed.projects.find((candidate) => candidate.id === project)
  if (byId) return { data: byId.id }
  const byName = listed.projects.filter(
    (candidate) => candidate.name === project,
  )
  const hint = 'Retry with --project <id> from projects list --json.'
  if (byName.length === 0)
    return { error: { ...projectNotFoundByNameError(), hint } }
  if (byName.length > 1)
    return {
      error: {
        ...projectAmbiguousError(
          byName.map((candidate) => ({
            project_id: candidate.id,
            name: candidate.name,
            updated_at: candidate.updated_at,
          })),
        ),
        hint,
      },
    }
  return { data: byName[0]!.id }
}
