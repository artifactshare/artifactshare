import { createHash, randomUUID } from 'node:crypto'
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import {
  SkillDefaultResponseSchema,
  SkillDefaultSetResponseSchema,
  SkillGetResponseSchema,
  skillFolderSha256,
  type SkillCandidate,
  type SkillChoiceSource,
  type SkillGetResponse,
} from '@artifactshare/contract'
import {
  apiGet,
  apiPut,
  apiUrl,
  baseUrlOf,
  cliFetch,
  readJson,
} from '../api.js'
import { resolveProjectConfig } from '../destination.js'
import {
  configHomeUnavailableError,
  mapApiError,
  networkError,
  noDefaultSkillError,
  serviceError,
  skillCacheError,
  skillHashMismatchError,
  skillNotApprovedError,
  validationError,
} from '../errors.js'
import { DownloadManifestError, downloadRelativePath } from '../files.js'
import { writeFailure, writeSuccess } from '../output.js'
import {
  resolveArtifactId,
  resolveSkillId,
  targetResolutionError,
} from '../shared.js'
import { configHome } from '../token-store.js'
import type {
  CliError,
  CliOptions,
  FetchInit,
  OutputMode,
  ParsedArgs,
} from '../types.js'
import { isContract } from '../validators.js'
import {
  withAuthenticatedClient,
  type AuthenticatedCall,
} from './authenticated-client.js'
import { resolveProjectTarget } from './projects.js'
import { runSkillDefaultShow } from './skill-catalog.js'

type ReadCommand = 'skill get' | 'skill file' | 'skill path'
type Outcome<T> = { data: T; error?: never } | { error: CliError; data?: never }

type SkillRequest = {
  skillId: string | null
  project: string | undefined
  artifactId: string | null
  name: string | null
  none: boolean
  version: number | null
}

type ChosenSkill = {
  source: SkillChoiceSource | null
  project_id: string | null
  skill_id: string | null
  candidates?: SkillCandidate[]
  more_candidates?: boolean
  name_match?: 'none' | 'many'
}

const CACHE_ID = /^[A-Za-z0-9_-]+$/u

export async function runSkillGet(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill get'
  const request = skillRequest(command, parsed.positionals[0], parsed.options)
  if (request.error) return writeFailure(command, request.error, mode)
  await runSkillRead(
    command,
    parsed,
    mode,
    isRetry,
    request.data,
    async (
      call,
      chosen,
    ): Promise<Outcome<ChosenSkill & { skill: SkillGetResponse | null }>> => {
      if (!chosen.skill_id) return { data: { ...chosen, skill: null } }
      const skill = await fetchSkill(
        call,
        parsed.options,
        chosen.skill_id,
        readChoice(chosen),
        request.data.version,
      )
      if (skill.error) return skill
      return { data: { ...chosen, skill: skill.data } }
    },
  )
}

export async function runSkillFile(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill file'
  const path = parsed.positionals[0]?.replace(/^\/+/u, '')
  if (!path)
    return writeFailure(
      command,
      validationError(
        'File path is required.',
        'Pass a path from skill get --json data.skill.files, such as references/format.md.',
      ),
      mode,
    )
  const skill =
    typeof parsed.options.skill === 'string' ? parsed.options.skill : undefined
  const request = skillRequest(command, skill, parsed.options)
  if (request.error) return writeFailure(command, request.error, mode)
  await runSkillRead(
    command,
    parsed,
    mode,
    isRetry,
    request.data,
    async (call, chosen) => {
      if (!chosen.skill_id) return { error: noDefaultSkillError() }
      const bytes = await fetchSkillFile(
        call,
        parsed.options,
        chosen.skill_id,
        path,
        request.data.version,
      )
      if (bytes.error) return bytes
      return {
        data: {
          ...chosen,
          path: `/${path}`,
          sha256: sha256Of(bytes.data),
          size: bytes.data.byteLength,
          ...fileContent(bytes.data),
        },
      }
    },
  )
}

export async function runSkillPath(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill path'
  const request = skillRequest(command, parsed.positionals[0], parsed.options)
  if (request.error) return writeFailure(command, request.error, mode)
  const home = configHome()
  if (!home) return writeFailure(command, configHomeUnavailableError(), mode)
  await runSkillRead(
    command,
    parsed,
    mode,
    isRetry,
    request.data,
    async (call, chosen) => {
      if (!chosen.skill_id) return { error: noDefaultSkillError() }
      const skill = await fetchSkill(
        call,
        parsed.options,
        chosen.skill_id,
        readChoice(chosen),
        request.data.version,
      )
      if (skill.error) return skill
      if (
        !skill.data.scripts_approved &&
        skill.data.files.some((file) => file.executable)
      )
        return { error: skillNotApprovedError() }
      const cached = await materializeSkill(
        join(home, 'skill-cache'),
        skill.data,
        (path) =>
          fetchSkillFile(
            call,
            parsed.options,
            skill.data.id,
            path,
            skill.data.version.number,
          ),
      )
      if (cached.error) return cached
      return {
        data: {
          ...chosen,
          skill: {
            id: skill.data.id,
            name: skill.data.name,
            url: skill.data.url,
          },
          version: skill.data.version,
          path: cached.data.path,
          cache: cached.data.cache,
          scripts: skill.data.files.flatMap((file) =>
            file.executable ? [{ path: file.path }] : [],
          ),
        },
      }
    },
  )
}

export async function runSkillDefault(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'skill default'
  const [action, skill] = parsed.positionals
  const usage =
    'Run skill default show [--project <project>], skill default set <skill> [--project <project> | --workspace], or skill default clear [--project <project> | --workspace].'
  if (action === 'show') return await runSkillDefaultShow(parsed, mode)
  if (action !== 'set' && action !== 'clear')
    return writeFailure(
      command,
      validationError('Say show, set, or clear.', usage),
      mode,
    )
  if ((action === 'set') !== (skill !== undefined))
    return writeFailure(
      command,
      validationError(
        action === 'set'
          ? 'Skill is required.'
          : 'skill default clear takes no skill.',
        usage,
      ),
      mode,
    )
  const skillId = skill === undefined ? null : resolveSkillId(skill)
  if (skill !== undefined && !skillId)
    return writeFailure(command, targetResolutionError(skill, command), mode)
  const project =
    typeof parsed.options.project === 'string'
      ? parsed.options.project
      : undefined
  const workspace = parsed.options.workspace === true
  if (workspace && project !== undefined)
    return writeFailure(
      command,
      validationError('Pass --project or --workspace, not both.', usage),
      mode,
    )

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: {
      rerun: () => runSkillDefault(parsed, mode, true),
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
    const saved = await apiPut(
      '/api/cli/skills/default',
      call.token,
      {
        ...(projectId ? { project_id: projectId.data } : {}),
        ...(workspace ? { workspace: true } : {}),
        skill_id: skillId,
      },
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true, projectTarget: true },
    )
    if (saved.error) return saved
    if (!isContract(SkillDefaultSetResponseSchema, saved.body))
      return {
        error: serviceError('The server answered without the default skill.'),
      }
    return { data: saved.body }
  })
  if (result.error) {
    if (result.error.code === 'network_failed')
      return writeFailure(command, result.error, mode)
    return await result.recover()
  }
  return writeSuccess(command, result.data, mode)
}

async function runSkillRead<T>(
  command: ReadCommand,
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry: boolean,
  request: SkillRequest,
  read: (call: AuthenticatedCall, chosen: ChosenSkill) => Promise<Outcome<T>>,
): Promise<void> {
  const project = await resolveProjectConfig()
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    project,
    recovery: {
      rerun: () => RERUN[command](parsed, mode, true),
      isRetry,
    },
  })
  if (!client) return
  const result = await client.run(async (call) => {
    const chosen = await chooseSkill(
      call,
      parsed.options,
      request,
      project.config?.default_project_id ?? null,
    )
    if (chosen.error) return chosen
    return await read(call, chosen.data)
  })
  if (result.error) {
    if (result.error.code === 'network_failed')
      return writeFailure(command, result.error, mode)
    return await result.recover()
  }
  return writeSuccess(command, result.data, mode)
}

const RERUN = {
  'skill get': runSkillGet,
  'skill file': runSkillFile,
  'skill path': runSkillPath,
} satisfies Record<ReadCommand, unknown>

function skillRequest(
  command: ReadCommand,
  skill: string | undefined,
  options: CliOptions,
): Outcome<SkillRequest> {
  const skillId = skill ? resolveSkillId(skill) : null
  if (skill && !skillId) return { error: targetResolutionError(skill, command) }
  const project =
    typeof options.project === 'string' ? options.project : undefined
  const artifact =
    typeof options.artifact === 'string' ? options.artifact : undefined
  const artifactId = artifact ? resolveArtifactId(artifact) : null
  if (artifact && !artifactId)
    return { error: targetResolutionError(artifact, command, 'artifact') }
  const name =
    typeof options.name === 'string' && options.name.trim() !== ''
      ? options.name.trim()
      : null
  const none = options.none === true
  const given = [skillId, project, artifactId, name, none || undefined].filter(
    (value) => value !== null && value !== undefined,
  )
  if (given.length > 1)
    return {
      error: validationError(
        'Pass only one of a skill, --name, --artifact, --project, or --none.',
        "A skill or --name reads that skill; --artifact reads the skill the file you update followed; --project reads that project's default skill; --none records that the user asked for no skill.",
      ),
    }
  const version = options.skillVersion
  if (version === undefined)
    return {
      data: { skillId, project, artifactId, name, none, version: null },
    }
  if (typeof version !== 'string' || !/^[1-9][0-9]*$/u.test(version))
    return {
      error: validationError(
        '--skill-version must be a version number.',
        'Pass a number from the skill version history, such as --skill-version 2.',
      ),
    }
  if (!skillId)
    return {
      error: validationError(
        '--skill-version needs a skill.',
        'Pass the skill ID together with the version number.',
      ),
    }
  return {
    data: {
      skillId,
      project,
      artifactId,
      name,
      none,
      version: Number(version),
    },
  }
}

async function chooseSkill(
  call: AuthenticatedCall,
  options: CliOptions,
  request: SkillRequest,
  configuredProjectId: string | null,
): Promise<Outcome<ChosenSkill>> {
  if (request.skillId)
    return {
      data: {
        source: 'requested',
        project_id: null,
        skill_id: request.skillId,
      },
    }
  let projectId = configuredProjectId
  if (request.project !== undefined) {
    const found = await resolveProjectTarget(request.project, options, call)
    if (found.error) return found
    projectId = found.data
  }
  const query = new URLSearchParams({ workspace_default: '1' })
  if (request.none) query.set('none', '1')
  else if (request.name) query.set('name', request.name)
  else if (request.artifactId) query.set('artifact_id', request.artifactId)
  else if (projectId) query.set('project_id', projectId)
  const resolved = await apiGet(
    `/api/cli/skills/default?${query}`,
    call.token,
    options,
    call.init,
    { ...call.errors, projectTarget: true },
  )
  if (resolved.error) return resolved
  if (!isContract(SkillDefaultResponseSchema, resolved.body))
    return {
      error: serviceError('The server answered without the default skill.'),
    }
  return {
    data: {
      source: resolved.body.source,
      project_id:
        request.none || request.name || request.artifactId ? null : projectId,
      skill_id: resolved.body.skill?.id ?? null,
      ...(resolved.body.candidates
        ? {
            candidates: resolved.body.candidates,
            more_candidates: resolved.body.more_candidates ?? false,
          }
        : {}),
      ...(resolved.body.name_match
        ? { name_match: resolved.body.name_match }
        : {}),
    },
  }
}

function readChoice(chosen: ChosenSkill): 'default' | 'chosen' {
  return chosen.source === 'requested' ? 'chosen' : 'default'
}

async function fetchSkill(
  call: AuthenticatedCall,
  options: CliOptions,
  skillId: string,
  choice: 'default' | 'chosen',
  version: number | null,
): Promise<Outcome<SkillGetResponse>> {
  const query = new URLSearchParams({
    ...(version ? { version: String(version) } : {}),
    choice,
  })
  const result = await apiGet(
    `/api/cli/skills/${encodeURIComponent(skillId)}?${query}`,
    call.token,
    options,
    call.init,
    { ...call.errors, artifactTarget: true },
  )
  if (result.error) return result
  if (!isContract(SkillGetResponseSchema, result.body))
    return { error: serviceError('The server answered without the skill.') }
  return { data: result.body }
}

async function fetchSkillFile(
  call: AuthenticatedCall,
  options: CliOptions,
  skillId: string,
  path: string,
  version: number | null,
): Promise<Outcome<Buffer>> {
  const encodedPath = path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment).replace(/\./gu, '%2E'))
    .join('/')
  const response = await cliFetch(
    apiUrl(
      `/api/cli/skills/${encodeURIComponent(skillId)}/files/${encodedPath}${version ? `?version=${version}` : ''}`,
      baseUrlOf(options),
    ),
    {
      headers: { Authorization: `Bearer ${call.token}` },
      ...call.init,
    } as FetchInit,
  )
  if ('networkError' in response)
    return { error: networkError(response.networkError) }
  if (!response.ok)
    return {
      error: mapApiError(response.status, await readJson(response), {
        ...call.errors,
        artifactTarget: true,
      }),
    }
  try {
    return { data: Buffer.from(await response.arrayBuffer()) }
  } catch (error) {
    return { error: networkError(error) }
  }
}

type CachedSkill = { path: string; cache: 'hit' | 'filled' | 'repaired' }

async function materializeSkill(
  root: string,
  skill: SkillGetResponse,
  fetchFile: (path: string) => Promise<Outcome<Buffer>>,
): Promise<Outcome<CachedSkill>> {
  if (!CACHE_ID.test(skill.id) || !CACHE_ID.test(skill.version.id))
    return {
      error: serviceError('The server answered with an unusable skill id.'),
    }
  let files: Array<SkillGetResponse['files'][number] & { relative: string }>
  try {
    files = skill.files.map((file) => ({
      ...file,
      relative: downloadRelativePath(file.path),
    }))
  } catch (error) {
    if (error instanceof DownloadManifestError)
      return { error: serviceError(error.message) }
    throw error
  }
  const folder = join(root, skill.id, skill.version.id)
  const expected = skill.version.folder_sha256
  try {
    const before = await folderSha256(folder)
    if (before === expected) {
      await makeScriptsExecutable(folder, files)
      return { data: { path: folder, cache: 'hit' } }
    }

    const temp = `${folder}.${randomUUID()}.tmp`
    try {
      for (const file of files) {
        const bytes = await fetchFile(file.path)
        if (bytes.error) return bytes
        if (
          bytes.data.byteLength !== file.size ||
          sha256Of(bytes.data) !== file.sha256
        )
          return { error: skillHashMismatchError(file.path) }
        const target = join(temp, file.relative)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, bytes.data)
      }
      if ((await folderSha256(temp)) !== expected)
        return { error: skillHashMismatchError('/') }
      await makeScriptsExecutable(temp, files)
      await replaceFolder(temp, folder, expected)
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
    return {
      data: {
        path: folder,
        cache: before === 'missing' ? 'filled' : 'repaired',
      },
    }
  } catch (error) {
    return { error: skillCacheError(error) }
  }
}

async function makeScriptsExecutable(
  folder: string,
  files: Array<{ relative: string; executable?: true | undefined }>,
): Promise<void> {
  for (const file of files)
    if (file.executable) await chmod(join(folder, file.relative), 0o755)
}

async function folderSha256(folder: string): Promise<string> {
  let entries
  try {
    entries = await readdir(folder, { recursive: true, withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw error
  }
  const files: Array<{ path: string; sha256: string }> = []
  for (const entry of entries) {
    if (entry.isDirectory()) continue
    if (!entry.isFile()) return 'not-a-skill-folder'
    const path = join(entry.parentPath, entry.name)
    files.push({
      path: `/${relative(folder, path).split(sep).join('/')}`,
      sha256: sha256Of(await readFile(path)),
    })
  }
  return await skillFolderSha256(files)
}

async function replaceFolder(
  temp: string,
  folder: string,
  expected: string,
): Promise<void> {
  await mkdir(dirname(folder), { recursive: true })
  const stale = `${folder}.${randomUUID()}.old`
  const moved = await rename(folder, stale).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )
  try {
    await rename(temp, folder)
  } catch (error) {
    if ((await folderSha256(folder)) !== expected) throw error
  } finally {
    if (moved) await rm(stale, { recursive: true, force: true })
  }
}

function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('base64url')
}

function fileContent(bytes: Buffer): {
  encoding: 'utf-8' | 'base64'
  content: string
} {
  try {
    return {
      encoding: 'utf-8',
      content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    }
  } catch {
    return { encoding: 'base64', content: bytes.toString('base64') }
  }
}
