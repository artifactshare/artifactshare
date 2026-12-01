import {
  ArtifactsListQuerySchema,
  CLI_STATIC_METADATA_HEADER,
} from '@artifactshare/contract'
import type { ArtifactGetResponse } from '@artifactshare/contract'
import type { CliError, OutputMode, ParsedArgs } from '../types.js'
import { apiUrl, baseUrlOf, cliFetch, readJson } from '../api.js'
import {
  mapApiError,
  networkError,
  serviceError,
  validationError,
} from '../errors.js'
import {
  artifactGetSuccessFields,
  artifactsListSuccessFields,
  writeFailure,
  writeSuccess,
} from '../output.js'
import {
  hasProjectIdHomeConflict,
  parseArtifactTarget,
  parseIncludeOptions,
  parseOffsetOption,
} from '../shared.js'
import {
  withAuthenticatedClient,
  type AuthenticatedCall,
} from './authenticated-client.js'

export type ArtifactReadTarget = {
  artifactId: string
  include: string[]
  versionId?: string | undefined
  offset: string | undefined
}

export async function runArtifactsGet(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
): Promise<void> {
  const command = 'artifacts get'
  const target = parseArtifactReadTarget(parsed, command)
  if (target.error) return writeFailure(command, target.error, mode)
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: {
      rerun: () => runArtifactsGet(parsed, mode, true),
      isRetry,
      interactiveLogin: false,
    },
  })
  if (!client) return
  const result = await client.run((call) =>
    fetchArtifact(call, parsed, target.value),
  )
  if (result.error) return await result.recover()
  return writeSuccess(command, result.data, mode)
}

function parseArtifactReadTarget(
  parsed: ParsedArgs,
  command: 'artifacts get' | 'open',
):
  | { value: ArtifactReadTarget; error?: never }
  | { error: CliError; value?: never } {
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL to read.',
  )
  if (target.error) return { error: target.error }
  const artifactId = target.artifactId

  const versionId = parsed.options.artifactVersion?.trim()
  if (parsed.options.artifactVersion !== undefined && !versionId)
    return {
      error: validationError(
        '--version must not be empty.',
        'Pass --version <version-id> or omit it for current content.',
      ),
    }
  const offset = parseOffsetOption(parsed.options.offset)
  if (offset.error) return { error: offset.error }
  const include = parseIncludeOptions(parsed.options.include)
  if (include.error) return { error: include.error }

  return {
    value: {
      artifactId,
      versionId,
      include: include.values,
      offset: offset.value,
    },
  }
}

export async function fetchArtifact(
  call: AuthenticatedCall,
  parsed: ParsedArgs,
  target: ArtifactReadTarget,
): Promise<{ data: ArtifactGetResponse; error?: never } | { error: CliError }> {
  const url = apiUrl(
    `/api/cli/artifacts/${encodeURIComponent(target.artifactId)}`,
    baseUrlOf(parsed.options),
  )
  if (target.versionId !== undefined)
    url.searchParams.set('version_id', target.versionId)
  if (target.offset !== undefined) url.searchParams.set('offset', target.offset)
  for (const item of target.include) {
    url.searchParams.append('include', item)
  }
  const response = await cliFetch(url, {
    headers: {
      Authorization: `Bearer ${call.token}`,
      ...(parsed.command === 'artifacts get'
        ? { [CLI_STATIC_METADATA_HEADER]: '1' }
        : {}),
    },
    ...call.init,
  })
  if ('networkError' in response) {
    return { error: networkError(response.networkError) }
  }

  const body = await readJson(response)
  if (!response.ok) {
    return {
      error: mapApiError(response.status, body, {
        ...call.errors,
        artifactTarget: true,
      }),
    }
  }
  if (!artifactGetSuccessFields(body)) {
    return {
      error: serviceError(
        'Artifact read succeeded but the response did not include source metadata.',
      ),
    }
  }
  return { data: body }
}

export async function runArtifactsList(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'artifacts list'
  const hasProjectId = parsed.options.projectId !== undefined
  const projectId = parsed.options.projectId?.trim() ?? ''
  const home = Boolean(parsed.options.home)
  if (hasProjectId && !projectId) {
    return writeFailure(
      command,
      validationError(
        '--project-id must not be empty.',
        'Pass --project-id <id>, use --home, or omit the destination filter.',
      ),
      mode,
    )
  }
  if (hasProjectIdHomeConflict(parsed.options)) {
    return writeFailure(
      command,
      validationError(
        'Artifact list destination is ambiguous.',
        'Choose only one destination filter: --project-id <id> or --home.',
        'destination_conflict',
      ),
      mode,
    )
  }
  const query = parsed.options.query?.trim()
  if (parsed.options.query !== undefined && !query) {
    return writeFailure(
      command,
      validationError(
        '--query must not be empty.',
        'Pass --query <text> or omit --query.',
      ),
      mode,
    )
  }

  const searchFields = {
    q: parsed.options.q?.trim(),
    owner_user_ids: parsed.options.ownerUserIds?.map((id) => id.trim()),
    date_field: parsed.options.dateField?.trim(),
    days: parsed.options.days?.trim(),
    from: parsed.options.from?.trim(),
    to: parsed.options.to?.trim(),
  }
  const validated = ArtifactsListQuerySchema.safeParse({
    ...searchFields,
    query,
  })
  if (
    !validated.success ||
    Object.values(searchFields).some((value) => value === '')
  )
    return writeFailure(
      command,
      validationError(
        'Invalid search filters.',
        'Use --q for body search or --query for titles, not both; supply nonblank values and a valid period.',
      ),
      mode,
    )

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
  })
  if (!client) return

  const url = apiUrl('/api/cli/artifacts', baseUrlOf(parsed.options))
  if (home) url.searchParams.set('project_id', '')
  else if (projectId) url.searchParams.set('project_id', projectId)
  if (query) url.searchParams.set('query', query)
  for (const [key, value] of Object.entries(searchFields)) {
    if (Array.isArray(value))
      for (const id of value) url.searchParams.append(key, id)
    else if (value !== undefined) url.searchParams.set(key, value)
  }
  if (parsed.options.cursor?.trim()) {
    url.searchParams.set('cursor', parsed.options.cursor.trim())
  }

  const result = await client.run(async (call) => {
    const response = await cliFetch(url, {
      headers: { Authorization: `Bearer ${call.token}` },
      ...call.init,
    })
    if ('networkError' in response) {
      return { error: networkError(response.networkError) }
    }
    const body = await readJson(response)
    if (!response.ok) {
      return { error: mapApiError(response.status, body, call.errors) }
    }
    return { data: body }
  })
  if (result.error) return await result.recover()
  const body = result.data
  if (!artifactsListSuccessFields(body)) {
    return writeFailure(
      command,
      serviceError(
        'Artifact list succeeded but the response did not include list metadata.',
      ),
      mode,
    )
  }
  return writeSuccess(command, body, mode)
}
