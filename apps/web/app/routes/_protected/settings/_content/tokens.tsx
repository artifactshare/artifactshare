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
import { mcpAccessSchema } from '~/lib/mcp-connection'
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
import {
  endAppSignIn,
  listAppSignIns,
} from '~/services/auth/app-sign-ins.server'
import { createDb } from '~/services/db.server'
import {
  disconnectMcp,
  listMcpConnections,
  setMcpAccess,
} from '~/services/mcp/connections.server'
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
  const [tokens, cliFamilies, mcpConnections, appSignIns] = await Promise.all([
    listApiTokens(db, user.id),
    listCliRefreshCredentialFamilies(db, user.id),
    listMcpConnections(db, user.id),
    listAppSignIns(db, user.id),
  ])
  return { tokens, createdToken: null, cliFamilies, mcpConnections, appSignIns }
}

export function action({ request, context }: Route.ActionArgs) {
  return runConfirmedMutation(async () => {
    const form = await request.formData()
    const intent = stringValue(form.get('intent')) ?? ''
    if (intent === 'create') return createToken(context, form)
    if (intent === 'set-mcp-access') return changeMcpAccess(context, form)
    return revokeCredential(context, form, intent)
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

export type ChangeMcpAccessAction = typeof changeMcpAccess

async function changeMcpAccess(
  context: Route.ActionArgs['context'],
  form: FormData,
) {
  const intent = 'set-mcp-access' as const
  const user = requireUser(context)
  const clientId = stringValue(form.get('clientId'))
  const access = mcpAccessSchema.safeParse(form.get('access'))
  if (
    !clientId ||
    !access.success ||
    !(await setMcpAccess(createDb(), user.id, clientId, access.data))
  )
    return data(
      { ok: false as const, code: 'access-failed' as const, intent },
      { status: 400 },
    )
  return data({ ok: true as const, code: 'access-changed' as const, intent })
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
  } else if (intent === 'disconnect-mcp') {
    const clientId = stringValue(form.get('clientId'))
    if (!clientId)
      return data(
        { ok: false as const, code: 'revoke-failed', intent },
        { status: 400 },
      )
    await disconnectMcp(db, user.id, { clientId })
  } else if (intent === 'disconnect-all-mcp') {
    await disconnectMcp(db, user.id, 'all')
  } else if (intent === 'sign-out-app') {
    const id = stringValue(form.get('signInId'))
    if (!id)
      return data(
        { ok: false as const, code: 'revoke-failed', intent },
        { status: 400 },
      )
    await endAppSignIn(db, user.id, { id })
  } else if (intent === 'sign-out-all-apps') {
    await endAppSignIn(db, user.id, 'all')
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
    intent === 'revoke-all-cli-families' ||
    intent === 'disconnect-mcp' ||
    intent === 'disconnect-all-mcp' ||
    intent === 'sign-out-app' ||
    intent === 'sign-out-all-apps'
  )
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (submission, form) => {
    const intent = stringValue(form.get('intent')) ?? ''
    return isRevokeIntent(intent) || intent === 'set-mcp-access'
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
