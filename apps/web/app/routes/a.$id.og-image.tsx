import { displayTitle } from '~/lib/display-title'
import { openShareable } from '~/modules/access'
import { createDb } from '~/services/db.server'
import { env } from 'cloudflare:workers'
import { isProduction, linkViewerUrl, devAppPort } from '~/lib/hosts'
import { fetchShareOgImage } from '~/services/og/og-image-worker.server'

export async function loader({
  params,
  request,
}: {
  params: { id?: string }
  request: Request
}) {
  if (!params.id) {
    throw new Response('Not found', { status: 404 })
  }

  const db = createDb()
  const opened = await openShareable(
    db,
    {
      shareableId: params.id,
      viewerUserId: null,
      now: new Date().toISOString(),
    },
    (shareable) =>
      shareable
        .innerJoin('users', 'users.id', 'shareables.owner_user_id')
        .leftJoin('versions', 'versions.id', 'shareables.current_version_id')
        .select([
          'shareables.id',
          'shareables.name',
          'shareables.derived_title',
          'shareables.title_override',
          'shareables.visibility',
          'users.email as owner_email',
          'users.name as owner_name',
          'users.image as owner_image',
          'versions.r2_key',
        ]),
  )
  if (
    opened.kind !== 'open' ||
    opened.shareable.visibility !== 'link' ||
    !opened.shareable.r2_key
  ) {
    throw new Response('Not found', { status: 404 })
  }
  const shareable = opened.shareable

  const canonicalUrl = new URL(
    linkViewerUrl(isProduction(env), shareable.id, devAppPort(env)),
  )
  const ownerAvatarUrl = safeOwnerAvatarUrl(
    shareable.owner_image,
    new URL(`/a/${shareable.id}`, env.BETTER_AUTH_URL),
  )
  return fetchShareOgImage({
    title: displayTitle({
      name: shareable.name,
      derivedTitle: shareable.derived_title,
      titleOverride: shareable.title_override,
    }),
    ownerLabel: shareable.owner_name?.trim() || shareable.owner_email,
    ownerAvatarUrl,
    urlLabel: canonicalUrl.host,
  })
}

export function safeOwnerAvatarUrl(
  value: string | null,
  canonicalUrl: URL,
): string | null {
  if (!value) return null
  try {
    const avatarUrl = new URL(value)
    if (
      avatarUrl.origin === canonicalUrl.origin &&
      avatarUrl.username === '' &&
      avatarUrl.password === '' &&
      avatarUrl.hash === '' &&
      /^\/api\/avatar\/[^/]+$/u.test(avatarUrl.pathname)
    ) {
      return avatarUrl.toString()
    }
    if (
      avatarUrl.protocol === 'https:' &&
      avatarUrl.hostname === 'lh3.googleusercontent.com' &&
      avatarUrl.port === '' &&
      avatarUrl.username === '' &&
      avatarUrl.password === '' &&
      avatarUrl.hash === '' &&
      /^\/(?:a|a-)\/[^/]+$/u.test(avatarUrl.pathname)
    ) {
      return avatarUrl.toString()
    }
  } catch {
    // Older or malformed provider values fall back to an initial avatar.
  }
  return null
}
