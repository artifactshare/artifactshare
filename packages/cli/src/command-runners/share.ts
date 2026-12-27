import {
  resolveAccountHomeVisibility,
  PRIVATE_DEFAULT_HINT,
} from '../home-visibility.js'
import type { ArtifactUploadQuery } from '@artifactshare/contract'
import type {
  CliError,
  CliOptions,
  OutputMode,
  ParsedArgs,
  ShareData,
} from '../types.js'
import { apiUrl, baseUrlOf } from '../api.js'
import { SHARE_OPTIONS, parseCommandOptions } from '../command-options.js'
import {
  destinationConflictError,
  resolveProjectConfig,
  resolveDefaultVisibility,
  resolveSharedProjectConfig,
  resolveDestination,
} from '../destination.js'
import {
  projectAmbiguousError,
  projectNotFoundByNameError,
  type ProjectNameCandidate,
  validationError,
  invalidExpectedVersion,
} from '../errors.js'
import { createUploadForm, prepareUploadPayload } from '../files.js'
import { uploadedImages } from '../markdown-images.js'
import { postShareUpload } from '../share-upload.js'
import { withAuthenticatedClient } from './authenticated-client.js'
import { writeFailure, writeSuccess } from '../output.js'
import { fetchProjects } from './projects.js'
import { arrayOption } from '../shared.js'

export async function runShare(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
  prepared?: Awaited<ReturnType<typeof prepareUploadPayload>>,
): Promise<void> {
  const command = 'share'
  const versionError = invalidExpectedVersion(parsed.options.expectedVersion)
  if (versionError) return writeFailure(command, versionError, mode)
  const targetPath = parsed.positionals[0]
  if (!targetPath) {
    return writeFailure(
      command,
      validationError(
        'Path is required.',
        'Pass a file or directory to share.',
      ),
      mode,
    )
  }
  const options = parseCommandOptions(SHARE_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)
  const {
    shareKey,
    linkExpiresAt: requestedExpiry,
    noLinkExpiry,
    projectName,
    visibility: visibilityOption,
    keyVisibility,
  } = options.value

  const conflict = destinationConflictError(parsed.options)
  if (conflict) return writeFailure(command, conflict, mode)

  const upload = prepared ?? (await prepareUploadPayload(targetPath))
  if (upload.error) return writeFailure(command, upload.error, mode)

  const project = await resolveProjectConfig()
  const baseUrl = baseUrlOf(parsed.options)

  let destinationOptions: CliOptions = parsed.options

  if (projectName === undefined) {
    const earlyDestination = resolveDestination(parsed.options, project.config)
    if (earlyDestination.error)
      return writeFailure(command, earlyDestination.error, mode)
  }

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    project,
    recovery: {
      rerun: () => runShare(parsed, mode, true, upload),
      isRetry,
    },
  })
  if (!client) return

  if (projectName !== undefined) {
    const resolved = await client.run(async (call) => {
      const found = await resolveProjectIdByName(
        projectName,
        call.token,
        parsed.options,
        call.init,
        call.errors,
      )
      return found.error ? { error: found.error } : { data: found.projectId }
    })
    if (resolved.error) return await resolved.recover()
    const { project: _project, ...rest } = parsed.options
    destinationOptions = { ...rest, projectId: resolved.data }
  }

  const destination = resolveDestination(destinationOptions, project.config)
  if (destination.error) return writeFailure(command, destination.error, mode)

  const initialForm = await createUploadForm()
  for (const [name, value] of upload.payload.form)
    initialForm.append(name, value)
  const grantEmails = arrayOption(parsed.options.grantEmail)
  const defaultVisibility =
    visibilityOption || destination.containerId
      ? null
      : await resolveDefaultVisibility(
          'home_audience',
          await resolveSharedProjectConfig(),
        )
  if (defaultVisibility && 'error' in defaultVisibility) {
    return writeFailure(command, defaultVisibility.error, mode)
  }
  const accountVisibility = defaultVisibility
    ? await client.run(async (call) => {
        const resolved = await resolveAccountHomeVisibility(
          defaultVisibility,
          call.token,
          parsed.options,
          call.init,
          call.errors,
        )
        return 'error' in resolved
          ? { error: resolved.error }
          : { data: resolved }
      })
    : null
  if (accountVisibility?.error) return await accountVisibility.recover()
  const homeVisibility = accountVisibility?.data
  const requestedVisibility =
    visibilityOption ??
    (destination.containerId ? 'project' : homeVisibility!.value)
  initialForm.set('visibility', requestedVisibility)
  for (const email of grantEmails) {
    initialForm.append('grant_email', email)
  }
  if (destination.containerId) {
    initialForm.set('container_id', destination.containerId)
  }
  if (requestedExpiry !== undefined) {
    initialForm.set('link_expires_at', requestedExpiry)
  } else if (noLinkExpiry) {
    initialForm.set('link_expires_at', 'null')
  }
  if (parsed.options.noSlackNotify === true) {
    initialForm.set('slack_notify', 'false')
  }

  const uploadQuery: ArtifactUploadQuery = {}
  if (shareKey !== null) {
    uploadQuery.publish_key = shareKey
    if (keyVisibility !== undefined) uploadQuery.key_visibility = keyVisibility
  }
  if (parsed.options.expectedVersion) {
    uploadQuery.expected_version = parsed.options.expectedVersion
  }
  if (upload.payload.kind === 'static_site') {
    uploadQuery.artifact_kind = 'static_site'
    if (destination.containerId) {
      uploadQuery.container_id = destination.containerId
    }
  }
  const uploadUrl = apiUrl('/api/shareables/uploads', baseUrl)
  for (const [key, value] of Object.entries(uploadQuery)) {
    if (value !== undefined) uploadUrl.searchParams.set(key, value)
  }

  const uploaded = await client.run(async (call) => {
    const result = await postShareUpload(
      {
        uploadUrl,
        token: call.token,
        form: initialForm,
        requestInit: call.init,
        errorOptions: {
          ...call.errors,
          ...(shareKey !== null
            ? {
                artifactTarget: true,
                operation: 'share' as const,
                linkExpiresAt: requestedExpiry,
                noLinkExpiry,
              }
            : {}),
        },
      },
      baseUrl,
      upload.payload.kind,
    )
    return 'error' in result ? { error: result.error } : { data: result.body }
  })
  if (uploaded.error) {
    if (uploaded.error.code === 'network_failed') {
      return writeFailure(command, uploaded.error, mode)
    }
    return await uploaded.recover()
  }

  const {
    id,
    url,
    versionId,
    artifactKind,
    visibility,
    linkExpiresAt,
    created,
    warnings,
    skillCheck,
    missingImages,
  } = uploaded.data
  const data: ShareData = {
    artifact: {
      id,
      url,
      kind: artifactKind,
    },
    version: {
      id: versionId,
    },
    result: { created },
    ...(shareKey !== null ? { key: shareKey } : {}),
    destination: destination.containerId
      ? { type: 'project', project_id: destination.containerId }
      : { type: 'home' },
    share: {
      visibility: visibility ?? requestedVisibility,
      ...(homeVisibility?.privateDefault && created && visibility === 'private'
        ? {
            visibility_source: 'product_default_private',
            visibility_hint: PRIVATE_DEFAULT_HINT,
          }
        : {}),
      grant_emails: grantEmails,
      link_expires_at: linkExpiresAt,
    },
    ...(warnings.length > 0 ? { warnings } : {}),
    ...uploadedImages(missingImages, upload.payload.images),
    ...(skillCheck ? { skill_check: skillCheck } : {}),
  }
  return writeSuccess(command, data, mode)
}

async function resolveProjectIdByName(
  projectName: string,
  token: string,
  options: CliOptions,
  init: Parameters<typeof fetchProjects>[2],
  errorOptions: Parameters<typeof fetchProjects>[3],
): Promise<
  { projectId: string; error?: never } | { error: CliError; projectId?: never }
> {
  const result = await fetchProjects(token, options, init, errorOptions)
  if (result.error) return { error: result.error }

  const candidates: ProjectNameCandidate[] = result.projects.flatMap(
    (project) => {
      if (project.name !== projectName) return []
      return [
        {
          project_id: project.id,
          name: project.name,
          updated_at: project.updated_at,
        },
      ]
    },
  )

  if (candidates.length === 0) return { error: projectNotFoundByNameError() }
  if (candidates.length > 1) return { error: projectAmbiguousError(candidates) }
  return { projectId: candidates[0]!.project_id }
}
