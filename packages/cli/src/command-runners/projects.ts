import {
  ProjectListEntrySchema,
  ProjectsListResponseSchema,
  ProjectCreateResponseSchema,
  ProjectEditResponseSchema,
  type ProjectCreateRequest,
} from '@artifactshare/contract'
import type {
  ApiErrorOptions,
  CliError,
  CliOptions,
  OutputMode,
  ParsedArgs,
  ProjectsCreateData,
  ProjectsEditData,
  ProjectsListData,
  ProjectsListEntry,
} from '../types.js'
import { apiGet, apiPost } from '../api.js'
import {
  configString,
  resolveDefaultVisibility,
  resolveProjectConfig,
  resolveSharedProjectConfig,
} from '../destination.js'
import {
  PROJECTS_CREATE_OPTIONS,
  PROJECTS_EDIT_OPTIONS,
  parseCommandOptions,
} from '../command-options.js'
import {
  projectAmbiguousError,
  projectNotFoundByNameError,
  serviceError,
  validationError,
} from '../errors.js'
import { writeFailure, writeSuccess, writeText } from '../output.js'
import { isRecord } from '../validators.js'
import {
  withAuthenticatedClient,
  type AuthenticatedCall,
} from './authenticated-client.js'

export type FetchedProject = {
  id: string
  name: string | null
  description: string | null
  base_visibility: string | null
  file_count: number | null
  updated_at: string | null
  default_skill?: { id: string; name: string } | null
}

export async function fetchProjects(
  token: string,
  options: CliOptions,
  init: Parameters<typeof apiGet>[3],
  errorOptions: ApiErrorOptions = {},
): Promise<
  | { projects: FetchedProject[]; error?: never }
  | { error: CliError; projects?: never }
> {
  const result = await apiGet(
    '/api/cli/projects',
    token,
    options,
    init,
    errorOptions,
  )
  if (result.error) return { error: result.error }

  const contracted = ProjectsListResponseSchema.safeParse(result.body)
  const rawProjects = contracted.success
    ? contracted.data.projects
    : isRecord(result.body) && Array.isArray(result.body.projects)
      ? result.body.projects
      : []
  const projects: FetchedProject[] = rawProjects
    .filter(isRecord)
    .flatMap((project) => {
      const id = configString(project.id)
      if (!id) return []
      return [
        {
          id,
          name: configString(project.name),
          description: configString(project.description),
          base_visibility: configString(project.base_visibility),
          file_count:
            typeof project.file_count === 'number' ? project.file_count : null,
          updated_at: configString(project.updated_at),
          ...defaultSkillOf(project.default_skill),
        },
      ]
    })
  return { projects }
}

function defaultSkillOf(value: unknown): Pick<FetchedProject, 'default_skill'> {
  const parsed = ProjectListEntrySchema.shape.default_skill.safeParse(value)
  return value === undefined || !parsed.success
    ? {}
    : { default_skill: parsed.data ?? null }
}

export async function resolveProjectTarget(
  project: string,
  options: CliOptions,
  call: AuthenticatedCall,
): Promise<{ data: string; error?: never } | { error: CliError }> {
  const listed = await fetchProjects(
    call.token,
    options,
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

export async function runProjectsList(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'projects list'
  const projectConfig = await resolveProjectConfig()
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    project: projectConfig,
  })
  if (!client) return

  const result = await client.run(async (call) => {
    const fetched = await fetchProjects(call.token, parsed.options, call.init, {
      ...call.errors,
    })
    return fetched.error ? { error: fetched.error } : { data: fetched.projects }
  })
  if (result.error) return await result.recover()

  const defaultProjectId = configString(
    projectConfig.config?.default_project_id,
  )
  const projects: ProjectsListEntry[] = result.data.map((project) => ({
    ...project,
    is_default: project.id === defaultProjectId,
  }))
  const data: ProjectsListData = {
    default_project_id: defaultProjectId,
    projects,
  }
  writeSuccess(command, data, mode)
  if (!mode.json && projects.length === 0) {
    writeText(
      'No projects yet. Create one on the web, then share with --project-id.\n',
    )
  }
}

export async function runProjectsCreate(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'projects create'
  const name = parsed.positionals[0]?.trim()
  if (!name) {
    return writeFailure(
      command,
      validationError(
        'Project name is required.',
        'Pass a project name: projects create <name>.',
      ),
      mode,
    )
  }
  const options = parseCommandOptions(PROJECTS_CREATE_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)
  const { visibility, description } = options.value

  const projectConfig = await resolveProjectConfig()
  const defaultVisibility = visibility
    ? null
    : await resolveDefaultVisibility(
        'default_project_visibility',
        await resolveSharedProjectConfig(),
      )
  if (defaultVisibility && 'error' in defaultVisibility) {
    return writeFailure(command, defaultVisibility.error, mode)
  }
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    project: projectConfig,
  })
  if (!client) return

  const result = await client.run(async (call) => {
    const created = await apiPost(
      '/api/cli/projects',
      call.token,
      {
        name,
        description: description ?? null,
        base_visibility: visibility ?? defaultVisibility!.value,
      } satisfies ProjectCreateRequest,
      parsed.options,
      call.init,
      { ...call.errors },
    )
    return created.error ? { error: created.error } : { data: created.body }
  })
  if (result.error) return await result.recover()

  const contracted = ProjectCreateResponseSchema.safeParse(result.data)
  const rawProject = isRecord(result.data) ? result.data.project : undefined
  const project = contracted.success
    ? contracted.data.project
    : isRecord(rawProject)
      ? rawProject
      : null
  const id = configString(project?.id)
  if (!id) {
    return writeFailure(
      command,
      serviceError('Project create succeeded but no project id was returned.'),
      mode,
    )
  }

  const data: ProjectsCreateData = {
    project: {
      id,
      name: configString(project?.name),
      description: configString(project?.description),
      base_visibility: configString(project?.base_visibility),
    },
    next_command: `npx --yes @artifactshare/cli share <path> --project-id ${id} --json`,
  }
  writeSuccess(command, data, mode)
}

export async function runProjectsEdit(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'projects edit'
  const projectId = parsed.positionals[0]?.trim()
  if (!projectId) {
    return writeFailure(
      command,
      validationError(
        'Project id is required.',
        'Pass a project id: projects edit <id>.',
      ),
      mode,
    )
  }

  const payload = parseCommandOptions(PROJECTS_EDIT_OPTIONS, parsed.options)
  if (payload.error) return writeFailure(command, payload.error, mode)

  const projectConfig = await resolveProjectConfig()
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    project: projectConfig,
  })
  if (!client) return

  const result = await client.run(async (call) => {
    const edited = await apiPost(
      `/api/cli/projects/${encodeURIComponent(projectId)}`,
      call.token,
      payload.value,
      parsed.options,
      call.init,
      { ...call.errors, projectTarget: true },
    )
    return edited.error ? { error: edited.error } : { data: edited.body }
  })
  if (result.error) return await result.recover()

  const data = parseProjectsEditData(result.data)
  if (!data) {
    return writeFailure(
      command,
      serviceError(
        'Project edit succeeded but the response did not include project data.',
      ),
      mode,
    )
  }
  writeSuccess(command, data, mode)
}

function parseProjectsEditData(body: unknown): ProjectsEditData | null {
  const contracted = ProjectEditResponseSchema.safeParse(body)
  if (contracted.success) {
    return {
      project: contracted.data.project,
      audience: contracted.data.audience,
    }
  }
  if (!isRecord(body) || !isRecord(body.project)) return null
  const { project } = body
  if (
    typeof project.id !== 'string' ||
    typeof project.archived !== 'boolean' ||
    !Array.isArray(body.audience) ||
    body.audience.some((email) => typeof email !== 'string')
  ) {
    return null
  }
  return {
    project: {
      id: project.id,
      name: configString(project.name),
      description: configString(project.description),
      base_visibility: configString(project.base_visibility),
      file_count:
        typeof project.file_count === 'number' ? project.file_count : null,
      archived: project.archived,
    },
    audience: body.audience,
  }
}
