import {
  blobHasMp4Signature,
  blobHasPdfMagic,
  isMp4FileName,
  isPdfFileName,
} from '../files.js'
import { prepareUploadSelection, uploadReadError } from '../upload-boundary.js'
import {
  type ArtifactAppendRequest,
  ArtifactAppendResponseSchema,
} from '@artifactshare/contract'
import type { AppendData, OutputMode, ParsedArgs } from '../types.js'
import { apiUrl, baseUrlOf, cliFetch, readJson } from '../api.js'
import {
  appendOutcomeUnknownError,
  mapApiError,
  validationError,
} from '../errors.js'
import { uploadedImages } from '../markdown-images.js'
import { withAuthenticatedClient } from './authenticated-client.js'
import { updateSuccessFields, writeFailure, writeSuccess } from '../output.js'
import { resolveArtifactId, targetResolutionError } from '../shared.js'
import { isContract } from '../validators.js'

export async function runAppend(
  parsed: ParsedArgs,
  mode: OutputMode,
  isRetry = false,
  preparedContent?: string,
): Promise<void> {
  const command = 'append'
  const input = parsed.positionals[0]
  const path = parsed.positionals[1]
  if (!input)
    return writeFailure(
      command,
      validationError(
        'Artifact is required.',
        'Pass an artifact ID or share URL.',
      ),
      mode,
    )
  if (!path)
    return writeFailure(
      command,
      validationError('Path is required.', 'Pass a non-empty UTF-8 file.'),
      mode,
    )
  const id = resolveArtifactId(input)
  if (!id)
    return writeFailure(command, targetResolutionError(input, 'append'), mode)
  let content = preparedContent
  if (content === undefined) {
    let selection
    try {
      selection = await prepareUploadSelection(path, true)
    } catch (error) {
      const failure = uploadReadError(error, path)
      if (failure.details?.reason === 'invalid_type') {
        failure.message = `Upload path ${path}: Path must be a non-empty file.`
        failure.why = failure.message
        failure.hint =
          'Append supports one non-empty UTF-8 file for Markdown or HTML artifacts.'
      }
      return writeFailure(command, failure, mode)
    }
    const file = selection.files[0]!
    if (file.blob.size === 0)
      return writeFailure(
        command,
        validationError(
          'Path must be a non-empty file.',
          'Append supports one non-empty UTF-8 file for Markdown or HTML artifacts.',
        ),
        mode,
      )
    if (isPdfFileName(file.name) && (await blobHasPdfMagic(file.blob)))
      return writeFailure(
        command,
        validationError(
          'Append does not support PDF files.',
          'Append adds UTF-8 text to Markdown or HTML artifacts. To replace a PDF artifact, run update <artifact> <file.pdf>.',
        ),
        mode,
      )
    if (isMp4FileName(file.name) && (await blobHasMp4Signature(file.blob)))
      return writeFailure(
        command,
        validationError(
          'Append does not support video files.',
          'Append adds UTF-8 text to Markdown or HTML artifacts. To replace a video artifact, run update <artifact> <file.mp4>.',
        ),
        mode,
      )
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(
        await file.blob.arrayBuffer(),
      )
    } catch {
      return writeFailure(
        command,
        validationError(
          'File is not valid UTF-8.',
          'Use a non-empty UTF-8 file and retry.',
        ),
        mode,
      )
    }
  }
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
    recovery: {
      rerun: () => runAppend(parsed, mode, true, content),
      isRetry,
    },
  })
  if (!client) return
  const appended = await client.run(async (call) => {
    const response = await cliFetch(
      apiUrl(
        `/api/cli/artifacts/${encodeURIComponent(id)}/append`,
        baseUrlOf(parsed.options),
      ),
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${call.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ content } satisfies ArtifactAppendRequest),
        ...call.init,
      },
    )
    if ('networkError' in response)
      return { error: appendOutcomeUnknownError(id, response.networkError) }
    const body = await readJson(response)
    if (!response.ok)
      return {
        error: mapApiError(response.status, body, {
          ...call.errors,
          artifactTarget: true,
          operation: 'append',
        }),
      }
    return { data: body }
  })
  if (appended.error) return await appended.recover()
  const body = appended.data
  const responseBody = isContract(ArtifactAppendResponseSchema, body)
    ? body
    : null
  const success: AppendData = {
    artifact: {
      id: responseBody?.id ?? id,
      url: responseBody?.shareUrl ?? `${baseUrlOf(parsed.options)}/a/${id}`,
      kind: responseBody?.artifactKind,
    },
    version: { id: responseBody?.versionId },
    result: { appended: true },
    ...uploadedImages(responseBody?.missing_images),
    ...(responseBody?.skill_check
      ? { skill_check: responseBody.skill_check }
      : {}),
  }
  if (!updateSuccessFields(success))
    return writeFailure(
      command,
      validationError(
        'Append succeeded but the response was incomplete.',
        'Retry the command.',
      ),
      mode,
    )
  return writeSuccess(command, success, mode)
}
