import { ArtifactUploadResponseSchema } from '@artifactshare/contract'
import type { UpgradeRequestView } from '~/components/app/upgrade-request-panel'
import type { PastedImage } from '~/lib/pasted-images'
import type { EditableVisibility } from '~/lib/shareable-types'
import {
  appendUploadFiles,
  isStaticSiteUpload,
} from '~/lib/upload-artifact-validation'

export type UploadOutcome =
  | { kind: 'uploaded'; id: string; afterCancel: boolean }
  | { kind: 'aborted' }
  | { kind: 'offline' }
  | { kind: 'signed-out' }
  | { kind: 'unconfirmed' }
  | {
      kind: 'refused'
      code: string | undefined
      staticSite: boolean
      upgradeRequest: UpgradeRequestView | null
    }

export type UploadRequest = {
  images: ReadonlyArray<PastedImage>
  visibility: EditableVisibility
  grantEmails: ReadonlyArray<string>
  containerId: string | null
  slackNotifyDisabled: boolean
}

export function appendSlackNotificationPreference(
  form: FormData,
  slackNotifyDisabled: boolean,
) {
  if (slackNotifyDisabled) form.set('slack_notify', 'false')
}

function uploadUrl(staticSite: boolean, containerId: string | null) {
  if (!staticSite) return '/api/shareables/uploads'
  const query = new URLSearchParams({ artifact_kind: 'static_site' })
  if (containerId) query.set('container_id', containerId)
  return `/api/shareables/uploads?${query}`
}

async function readRefusal(response: Response) {
  const body = (await response.json().catch(() => null)) as {
    error?: {
      code?: string
      details?: { upgrade_request?: UpgradeRequestView }
    }
  } | null
  return {
    code: body?.error?.code,
    upgradeRequest: body?.error?.details?.upgrade_request ?? null,
  }
}

export async function sendUpload(
  files: File[],
  request: UploadRequest,
  signal: AbortSignal,
): Promise<UploadOutcome> {
  const staticSite = isStaticSiteUpload(files)
  const form = new FormData()
  appendUploadFiles(form, files)
  for (const { path, file } of request.images) form.append('image', file, path)
  form.set('visibility', request.visibility)
  for (const email of request.grantEmails) form.append('grant_email', email)
  if (request.containerId) form.set('container_id', request.containerId)
  appendSlackNotificationPreference(form, request.slackNotifyDisabled)
  const response = await fetch(uploadUrl(staticSite, request.containerId), {
    method: 'POST',
    body: form,
    signal,
  }).catch(() => null)
  if (!response) return { kind: signal.aborted ? 'aborted' : 'offline' }
  if (response.ok) {
    const uploaded = ArtifactUploadResponseSchema.safeParse(
      await response.json().catch(() => null),
    )
    return uploaded.success
      ? { kind: 'uploaded', id: uploaded.data.id, afterCancel: signal.aborted }
      : { kind: 'unconfirmed' }
  }
  if (signal.aborted) return { kind: 'aborted' }
  if (response.status === 401) return { kind: 'signed-out' }
  return { kind: 'refused', staticSite, ...(await readRefusal(response)) }
}
