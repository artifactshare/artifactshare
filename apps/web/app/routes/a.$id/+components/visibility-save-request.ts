import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { MAX_GRANT_EMAILS } from '~/lib/grant-emails'
import {
  requestFailure,
  requestJson,
  type RequestFailure,
} from '~/lib/json-request'
import { resolveLinkExpiryDate } from '~/lib/link-expiry-date'
import type { Visibility } from '~/lib/shareable-types'
import type { SaveResponse } from '~/routes/api.shareables.$id.save'
import type { VisibilityDialogState } from './visibility-dialog-state'

export type SaveProblem = { key: TKey; vars?: Record<string, number> }

export type SaveFailure = { expiry: TKey } | { problem: SaveProblem }

export type VisibilitySaveReply =
  | { kind: 'saved'; body: SaveResponse }
  | { kind: 'failed'; failure: RequestFailure }

function linkExpiryMessage(maxDays: number | null): TKey {
  return maxDays === null
    ? 'visibilityDialog.link.expiryFrom'
    : 'visibilityDialog.link.expiryRange'
}

export function linkExpiryFormSchema({
  checked,
  maxDays,
}: {
  checked: boolean
  maxDays: number | null
}) {
  return z
    .object({ expiresOn: z.string().optional() })
    .superRefine(({ expiresOn }, ctx) => {
      if (!checked) return
      if (resolveLinkExpiryDate(expiresOn ?? null, maxDays).kind === 'ok')
        return
      ctx.addIssue({
        code: 'custom',
        path: ['expiresOn'],
        message: linkExpiryMessage(maxDays),
      })
    })
}

export function visibilityChanges({
  state,
  savedVisibility,
  linkExpiryChanged,
  pendingAddEmails,
  maxDays,
  slackMuted = false,
}: {
  state: VisibilityDialogState
  savedVisibility: Visibility
  linkExpiryChanged: boolean
  pendingAddEmails: ReadonlyArray<string>
  maxDays: number | null
  slackMuted?: boolean
}): Record<string, unknown> {
  const finite = resolveLinkExpiryDate(state.linkExpiryDate, maxDays)
  const changes: Record<string, unknown> = {}
  if (state.selected !== savedVisibility) changes.visibility = state.selected
  if (linkExpiryChanged && state.linkExpiryUnlimited)
    changes.link_expires_at = null
  else if (linkExpiryChanged && finite.kind === 'ok')
    changes.link_expires_at = finite.expiresAt
  if (pendingAddEmails.length > 0) changes.addEmails = pendingAddEmails
  if (state.grants.pendingRemoves.size > 0)
    changes.removeEmails = Array.from(state.grants.pendingRemoves)
  if (slackMuted) changes.slack_notify = false
  return changes
}

function isSaveResponse(body: unknown): body is SaveResponse {
  return typeof body === 'object' && body !== null && 'visibility' in body
}

export async function saveVisibility(
  shareableId: string,
  changes: Record<string, unknown>,
): Promise<VisibilitySaveReply> {
  const reply = await requestJson(
    `/api/shareables/${encodeURIComponent(shareableId)}/save`,
    'POST',
    changes,
  )
  if (reply === 'offline') return { kind: 'failed', failure: 'offline' }
  if (reply.ok && isSaveResponse(reply.body))
    return { kind: 'saved', body: reply.body }
  return { kind: 'failed', failure: requestFailure(reply) }
}

function detail(failure: Exclude<RequestFailure, 'offline'>, name: string) {
  const value = failure.details?.[name]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

const PROBLEM_BY_CODE: Partial<Record<string, TKey>> = {
  'commit-failed': 'visibilityDialog.error.storageFailed',
  'workspace-unavailable': 'visibilityDialog.error.workspaceUnavailable',
  'link-sharing-disabled': 'visibilityDialog.link.unavailable',
  'bot-artifact-grant-unsupported': 'visibilityDialog.error.botGrant',
}

export function saveFailure(failure: RequestFailure): SaveFailure {
  if (failure === 'offline') return { problem: { key: 'form.offline' } }
  if (failure.status === 401)
    return { problem: { key: 'visibilityDialog.error.signedOut' } }
  if (failure.code === 'link-expiry-invalid')
    return { expiry: 'visibilityDialog.link.expiryInvalid' }
  if (failure.code === 'too-many-grants')
    return {
      problem: {
        key: 'visibilityDialog.grants.limitReached',
        vars: { limit: MAX_GRANT_EMAILS },
      },
    }
  if (failure.code === 'link-publish-rate-limited')
    return {
      problem: {
        key: 'visibilityDialog.link.rateLimited',
        vars: {
          limit: detail(failure, 'limit'),
          hours: Math.max(
            1,
            Math.ceil(detail(failure, 'retryAfterSeconds') / 3600),
          ),
        },
      },
    }
  const key = failure.code ? PROBLEM_BY_CODE[failure.code] : undefined
  if (key) return { problem: { key } }
  if (failure.status === 403 || failure.status === 404)
    return { problem: { key: 'visibilityDialog.error.unavailable' } }
  return { problem: { key: 'visibilityDialog.error.storageFailed' } }
}
