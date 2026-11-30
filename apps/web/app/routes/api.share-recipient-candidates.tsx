import { env } from 'cloudflare:workers'
import { z } from 'zod'
import { errorResponse } from '~/lib/api-errors'
import { readJsonBody } from '~/lib/json-body.server'
import { normalizeGrantEmailList } from '~/lib/grant-emails'
import {
  isRecipientSuggestionQuery,
  RECIPIENT_SUGGESTION_PENDING_EMAIL_LIMIT,
  RECIPIENT_SUGGESTION_QUERY_MAX_LENGTH,
  type RecipientSuggestion,
} from '~/lib/recipient-suggestions'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { suggestRecipients } from '~/services/recipient-suggestions.server'
import type { Route } from './+types/api.share-recipient-candidates'

export const middleware = [requireUserApiMiddleware]

export type RecipientCandidatesResponse = { candidates: RecipientSuggestion[] }

const suggestionTargetId = z.string().min(1).max(100)

const SuggestionRequestSchema = z.object({
  query: z
    .string()
    .refine(
      (query) =>
        Array.from(query).length <= RECIPIENT_SUGGESTION_QUERY_MAX_LENGTH,
    ),
  pendingEmails: z
    .array(z.string())
    .max(RECIPIENT_SUGGESTION_PENDING_EMAIL_LIMIT)
    .transform((emails) => normalizeGrantEmailList(emails)),
  context: z.union([
    z.strictObject({ kind: z.literal('upload') }),
    z.object({
      kind: z.enum(['shareable', 'project']),
      id: suggestionTargetId,
    }),
  ]),
})

export function loader() {
  return new Response('Method Not Allowed', { status: 405 })
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 })
  }
  const parsed = await readJsonBody(request, SuggestionRequestSchema)
  if (!parsed) {
    return errorResponse(
      'invalid-suggestion-body',
      'Invalid suggestion body.',
      400,
    )
  }

  const user = requireUser(context)
  const limited = await env.RECIPIENT_SUGGESTIONS_RATELIMIT.limit({
    key: user.id,
  }).catch(() => null)
  if (!limited) {
    return errorResponse(
      'suggestions-unavailable',
      'Recipient suggestions are temporarily unavailable.',
      503,
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
  if (!limited.success) {
    return errorResponse('rate-limited', 'Too many suggestion requests.', 429, {
      headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '60' },
    })
  }
  if (!isRecipientSuggestionQuery(parsed.query)) {
    return Response.json(
      { candidates: [] },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
  const result = await suggestRecipients(
    createDb(),
    user,
    parsed.context,
    parsed.query,
    parsed.pendingEmails,
  )
  if (result.kind === 'forbidden') {
    return errorResponse('forbidden', 'Forbidden.', 403, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }
  return Response.json(
    { candidates: result.candidates },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
