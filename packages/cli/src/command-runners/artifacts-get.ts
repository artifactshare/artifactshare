import { CLI_STATIC_METADATA_HEADER } from '@artifactshare/contract'
import type { ArtifactGetResponse } from '@artifactshare/contract'
import type { CliError, OutputMode, ParsedArgs } from '../types.js'
import { apiUrl, baseUrlOf, cliFetch, readJson } from '../api.js'
import {
  ARTIFACTS_LIST_OPTIONS,
  ARTIFACT_READ_OPTIONS,
  parseCommandOptions,
} from '../command-options.js'
import { mapApiError, networkError, serviceError } from '../errors.js'
import {
  artifactGetSuccessFields,
  artifactsListSuccessFields,
  writeFailure,
  writeSuccess,
} from '../output.js'
import { parseArtifactTarget } from '../shared.js'
import {
  withAuthenticatedClient,
  type AuthenticatedCall,
} from './authenticated-client.js'

export type ArtifactReadTarget = {
  artifactId: string
  include: string[]
  versionId: string | undefined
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
  const options = parseCommandOptions(ARTIFACT_READ_OPTIONS, parsed.options)
  if (options.error) return { error: options.error }
  return { value: { artifactId: target.artifactId, ...options.value } }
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
  const options = parseCommandOptions(ARTIFACTS_LIST_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)
  const { home, projectId, query, search, cursor } = options.value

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
  for (const [key, value] of Object.entries(search)) {
    if (Array.isArray(value))
      for (const id of value) url.searchParams.append(key, id)
    else if (value !== undefined) url.searchParams.set(key, value)
  }
  if (cursor) url.searchParams.set('cursor', cursor)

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
