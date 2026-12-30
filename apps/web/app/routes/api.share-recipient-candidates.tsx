import { env } from 'cloudflare:workers'
import { z } from 'zod'
import { errorResponse, methodNotAllowed } from '~/lib/api-errors'
import { readJsonBody } from '~/lib/json-body.server'
import { normalizeGrantEmailList } from '~/lib/grant-emails'
import {
  isRecipientSuggestionQuery,
  RECIPIENT_SUGGESTION_PENDING_EMAIL_LIMIT,
  RECIPIENT_SUGGESTION_QUERY_MAX_LENGTH,
} from '~/lib/recipient-suggestions'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  RATE_LIMIT_WINDOW_SECONDS,
  takeRateLimit,
} from '~/services/rate-limit.server'
import { suggestRecipients } from '~/services/recipient-suggestions.server'
import type { Route } from './+types/api.share-recipient-candidates'

export const middleware = [requireUserApiMiddleware]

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
  return methodNotAllowed()
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return methodNotAllowed()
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
  const taken = await takeRateLimit(
    'recipient-suggestions',
    env.RECIPIENT_SUGGESTIONS_RATELIMIT,
    user.id,
  )
  if (taken === 'unknown') {
    return errorResponse(
      'suggestions-unavailable',
      'Recipient suggestions are temporarily unavailable.',
      503,
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
  if (taken === 'limited') {
    return errorResponse('rate-limited', 'Too many suggestion requests.', 429, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Retry-After': String(RATE_LIMIT_WINDOW_SECONDS),
      },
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
