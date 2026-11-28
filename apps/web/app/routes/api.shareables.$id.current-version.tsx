import {
  ArtifactIdParamsSchema,
  ArtifactVersionLookupResponseSchema,
} from '@artifactshare/contract'
import { errorResponse } from '~/lib/api-errors'
import { linkDomainContext } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { openShareable } from '~/modules/access'
import type { Route } from './+types/api.shareables.$id.current-version'

const headers = { 'Cache-Control': 'private, no-store' }
const responseSchema = ArtifactVersionLookupResponseSchema.pick({
  currentVersionId: true,
})

function notFound() {
  return errorResponse('not-found', 'Shareable not found.', 404, { headers })
}

export async function loader({ context, params }: Route.LoaderArgs) {
  const parsed = ArtifactIdParamsSchema.safeParse(params)
  const linkDomain = context.get(linkDomainContext)
  if (
    !parsed.success ||
    (linkDomain && parsed.data.id !== linkDomain.shareableId)
  ) {
    return notFound()
  }
  const { id } = parsed.data
  const db = createDb()
  const opened = await openShareable(
    db,
    { shareableId: id, viewerUserId: null, now: new Date().toISOString() },
    (shareable) =>
      shareable
        .innerJoin('versions', 'versions.id', 'shareables.current_version_id')
        .select([
          'shareables.visibility',
          'shareables.current_version_id',
          'versions.r2_key',
        ]),
  )
  if (
    opened.kind !== 'open' ||
    opened.shareable.visibility !== 'link' ||
    !opened.shareable.current_version_id ||
    !opened.shareable.r2_key
  ) {
    return notFound()
  }
  const shareable = opened.shareable
  return Response.json(
    responseSchema.parse({ currentVersionId: shareable.current_version_id }),
    { headers },
  )
}

export function action() {
  return errorResponse('method-not-allowed', 'Method not allowed.', 405, {
    headers: { ...headers, Allow: 'GET, HEAD' },
  })
}
