import { parseSubmission, report } from '@conform-to/react/future'
import { data } from 'react-router'
import {
  interruptedReport,
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { interruptedOutcome } from '~/lib/settings-confirmation'
import type { Route } from './+types/tokens'
import { stringValue } from '~/lib/form'
import { validateForm } from '~/lib/forms'
import { tokenFormSchema } from '~/lib/token-form'
import { requireUser } from '~/middleware/context'
import {
  createApiTokenOnce,
  listApiTokens,
  revokeApiToken,
} from '~/services/api-tokens.server'
import {
  listCliRefreshCredentialFamilies,
  revokeCliRefreshCredentialFamily,
  revokeAllCliRefreshCredentialFamilies,
} from '~/services/cli/cli-refresh-credentials.server'
import { createDb } from '~/services/db.server'
import ApiTokensPage, {
  type TokensLoaderData,
} from '../+components/ai-tools-page'
import { pageTitleMeta } from '~/lib/page-title'

// React Router passes loaderData only to a default export declared here.
export default ApiTokensPage

export async function loader({
  context,
}: Route.LoaderArgs): Promise<TokensLoaderData> {
  const user = requireUser(context)
  const db = createDb()
  const tokens = await listApiTokens(db, user.id)
  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await
  const cliFamilies = await listCliRefreshCredentialFamilies(db, user.id)
  return { tokens, createdToken: null, cliFamilies }
}

export function action({ request, context }: Route.ActionArgs) {
  return runConfirmedMutation(async () => {
    const form = await request.formData()
    const intent = stringValue(form.get('intent')) ?? ''
    return intent === 'create'
      ? createToken(context, form)
      : revokeCredential(context, form, intent)
  })
}

async function createToken(
  context: Route.ActionArgs['context'],
  form: FormData,
) {
  const user = requireUser(context)
  const submission = parseSubmission(form)
  const { error, value } = validateForm(tokenFormSchema, submission.payload)
  if (!value)
    return data(
      { intent: 'create' as const, result: report(submission, { error }) },
      { status: 400 },
    )
  const created = await createApiTokenOnce(
    createDb(),
    user.id,
    value.name,
    value.idempotencyKey,
  )
  if (created.kind === 'already-created')
    return data(
      {
        ok: true as const,
        code: 'already-created' as const,
        intent: 'create' as const,
        id: created.id,
        name: created.name,
        result: report(submission),
      },
      { status: 200 },
    )
  return data(
    {
      ok: true as const,
      code: 'created' as const,
      intent: 'create' as const,
      token: created.token,
      name: created.name,
      result: report(submission, { reset: true }),
    },
    { status: 200 },
  )
}

export type RevokeCredentialAction = typeof revokeCredential

async function revokeCredential(
  context: Route.ActionArgs['context'],
  form: FormData,
  intent: string,
) {
  const user = requireUser(context)
  const db = createDb()

  if (!isRevokeIntent(intent))
    return data(
      { ok: false as const, intent, code: 'invalid' },
      { status: 400 },
    )

  if (intent === 'revoke') {
    const id = stringValue(form.get('tokenId'))
    if (!id)
      return data(
        { ok: false as const, code: 'revoke-failed', intent },
        { status: 400 },
      )
    if (!(await revokeApiToken(db, user.id, id)))
      return data(
        { ok: false as const, code: 'revoke-unavailable', intent },
        { status: 404 },
      )
  } else if (intent === 'revoke-cli-family') {
    const id = stringValue(form.get('familyId'))
    if (!id)
      return data(
        { ok: false as const, code: 'revoke-failed', intent },
        { status: 400 },
      )
    if ((await revokeCliRefreshCredentialFamily(db, user.id, id)) === 'noop')
      return data(
        { ok: true as const, code: 'cli-revoke-noop' as const, intent },
        { status: 200 },
      )
  } else {
    await revokeAllCliRefreshCredentialFamilies(db, user.id)
  }
  return data(
    { ok: true as const, code: 'revoked' as const, intent },
    { status: 200 },
  )
}

function isRevokeIntent(intent: string) {
  return (
    intent === 'revoke' ||
    intent === 'revoke-cli-family' ||
    intent === 'revoke-all-cli-families'
  )
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (submission, form) => {
    const intent = stringValue(form.get('intent')) ?? ''
    return isRevokeIntent(intent)
      ? interruptedOutcome(intent)
      : {
          intent: 'create' as const,
          result: interruptedReport(
            submission,
            'team.tokens.createInterrupted',
          ),
        }
  })
}

export const meta = pageTitleMeta('settings.connections')
