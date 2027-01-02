import { displayTitle } from '~/lib/display-title'
import { readArtifactText } from '~/services/artifact/artifact-text.server'
import { authorizeSandboxDelivery } from '~/services/sandbox/sandbox-delivery.server'
import { recordFileAccess } from '~/services/audit/access-log.server'
import { withDb } from '~/services/db.server'
import type { Route } from './+types/a.$id.text'

const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
}

export async function loader(args: Route.LoaderArgs) {
  const { method } = args.request
  const respond = (body: string, status = 200, type = 'text/plain') =>
    new Response(method === 'HEAD' ? null : body, {
      status,
      headers: { ...headers, 'Content-Type': `${type}; charset=utf-8` },
    })
  if (method !== 'GET' && method !== 'HEAD')
    return respond('Method not allowed', 405)
  const authorized = await withDb((db) =>
    authorizeSandboxDelivery(db, args, 'text'),
  )
  if (!authorized.ok)
    return authorized.status === 503
      ? respond('Unavailable', 503)
      : respond('Not found', 404)
  const text = await readArtifactText(authorized.version)
  if (!text) return respond('Not found', 404)
  if (method === 'GET') recordFileAccess('artifact.view', args.params.id)
  if (text.format === 'markdown')
    return respond(text.text, 200, 'text/markdown')
  const { shareable } = authorized
  const title = displayTitle({
    titleOverride: shareable.title_override,
    derivedTitle: shareable.derived_title,
    name: shareable.name,
  })
  return respond(`# ${title}\n\n${text.text}\n`)
}

export const action = loader
