import { z } from 'zod'
import { AppDestinations } from '~/components/app/app-destinations'
import { DeviceOtherAccount } from '~/components/app/device-account'
import { pageTitleMeta } from '~/lib/page-title'
import { requireUserMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import {
  allowPublisherDestination,
  findPublisherClient,
  listPublisherDestinations,
  removePublisherDestination,
} from '~/modules/organize'
import { withDb } from '~/services/db.server'
import type { Route } from './+types/destinations.$clientId'

export const middleware = [requireUserMiddleware]

const ChangeSchema = z.object({
  intent: z.enum(['allow', 'remove']),
  projectId: z.string().min(1),
})

export async function loader({ context, params, request }: Route.LoaderArgs) {
  const user = requireUser(context)
  const account = { email: user.email, workspace: user.hd }
  const expected = new URL(request.url).searchParams.get('account')
  if (expected && expected !== user.id)
    return { kind: 'other-account' as const, account }
  return await withDb(async (db) => {
    const client = await findPublisherClient(db, user, params.clientId)
    if (!client) throw new Response('Not found', { status: 404 })
    return {
      kind: 'ready' as const,
      account,
      appName: client.name,
      destinations: await listPublisherDestinations(db, user, client.id),
    }
  })
}

export async function action({ context, params, request }: Route.ActionArgs) {
  const user = requireUser(context)
  const change = ChangeSchema.safeParse(
    Object.fromEntries(await request.formData()),
  )
  if (!change.success) throw new Response('Bad request', { status: 400 })
  const { intent, projectId } = change.data
  return await withDb(async (db) => {
    const client = await findPublisherClient(db, user, params.clientId)
    if (!client) throw new Response('Not found', { status: 404 })
    if (intent === 'allow')
      return {
        intent,
        ok: await allowPublisherDestination(db, user, client.id, projectId),
      }
    await removePublisherDestination(db, user, client.id, projectId)
    return { intent, ok: true }
  })
}

export default function Destinations({ loaderData }: Route.ComponentProps) {
  if (loaderData.kind === 'other-account')
    return (
      <DeviceOtherAccount
        account={loaderData.account}
        body="destinations.otherAccount"
      />
    )
  return <AppDestinations {...loaderData} />
}

export const meta = pageTitleMeta('destinations.title')
