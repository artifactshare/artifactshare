import { z } from 'zod'
import {
  errorResponse,
  linkPublishRateLimitedResponse,
  refusalResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import { EDITABLE_VISIBILITIES, type Visibility } from '~/lib/shareable-types'
import { readJsonBody } from '~/lib/json-body.server'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { commitDialogChanges, type GrantEntry } from '~/modules/sharing'
import type { Route } from './+types/api.shareables.$id.save'
import { assertNever } from '~/lib/assert-never'

export const middleware = [requireUserApiMiddleware]

export type SaveResponse = {
  visibility: Visibility
  grants: GrantEntry[]
  link_expires_at: string | null
}

const SavePayloadSchema = z
  .object({
    visibility: z.enum([...EDITABLE_VISIBILITIES]).optional(),
    link_expires_at: z.string().nullable().optional(),
    addEmails: z.array(z.string()).optional(),
    removeEmails: z.array(z.string()).optional(),
    slack_notify: z.boolean().optional(),
  })
  .transform(({ link_expires_at, slack_notify, ...changes }) => ({
    ...changes,
    ...(slack_notify !== undefined ? { slackNotify: slack_notify } : {}),
    ...(link_expires_at !== undefined
      ? { linkExpiresAt: link_expires_at }
      : {}),
  }))
  .refine(
    (changes) =>
      changes.visibility !== undefined ||
      changes.linkExpiresAt !== undefined ||
      (changes.addEmails?.length ?? 0) > 0 ||
      (changes.removeEmails?.length ?? 0) > 0,
  )

export function loader() {
  return methodNotAllowed()
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return methodNotAllowed()
  }

  const payload = await readJsonBody(request, SavePayloadSchema)
  if (!payload) {
    return errorResponse('invalid-save-body', 'Invalid save body.', 400)
  }

  const user = requireUser(context)
  const result = await commitDialogChanges(createDb(), user, params.id, payload)
  switch (result.kind) {
    case 'ok':
      return Response.json({
        visibility: result.visibility,
        grants: result.grants,
        link_expires_at: result.linkExpiresAt,
      } satisfies SaveResponse)
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'workspace-unavailable':
      return errorResponse(
        'workspace-unavailable',
        'Workspace visibility is unavailable for this account.',
        400,
      )
    case 'too-many-grants':
      return errorResponse(
        'too-many-grants',
        `Add up to ${result.limit} email addresses.`,
        400,
      )
    case 'commit-failed':
      return errorResponse('commit-failed', 'Failed to save changes.', 502)
    case 'link-sharing-disabled':
      return refusalResponse('link-sharing-disabled')
    case 'link-publish-rate-limited':
      return linkPublishRateLimitedResponse(result)
    case 'bot-artifact-grant-unsupported':
      return errorResponse(
        'bot-artifact-grant-unsupported',
        'Bots cannot receive artifact-level grants. Share the project with the bot instead.',
        400,
      )
    case 'link-expiry-invalid':
      return errorResponse(
        'link-expiry-invalid',
        'The link expiry is invalid for this workspace policy.',
        400,
      )
    default: {
      return assertNever(result)
    }
  }
}
