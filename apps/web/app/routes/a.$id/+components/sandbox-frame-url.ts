import {
  SANDBOX_DEV_SUFFIX,
  sandboxVersionIdentityFromHostname,
} from '~/lib/hosts'
import { withoutSearchParameters } from '~/lib/sandbox-delivery-query'
import {
  cfRayFrom,
  fetchJsonWithViewerTimeout,
  logViewerNetworkEvent,
  viewerFetchFailureReason,
} from '~/lib/viewer-network'
import { normalizeStaticSiteFramePath } from './export-actions'

export async function refreshSandboxFrameUrl(
  shareableId: string,
  versionId: string,
  targetUrl: string,
  options: {
    navigation?: boolean
    getHash?: () => string
    getTargetUrl?: () => string
  } = {},
): Promise<string | null> {
  let result: {
    response: Response
    body: { sandboxUrl?: unknown; renderType?: unknown } | null
  }
  try {
    result = await fetchJsonWithViewerTimeout<{
      sandboxUrl?: unknown
      renderType?: unknown
    }>(
      `/api/shareables/${encodeURIComponent(shareableId)}/sandbox-token?version=${encodeURIComponent(versionId)}`,
      { cache: 'no-store' },
    )
  } catch (error) {
    logViewerNetworkEvent({
      channel: 'fetch',
      purpose: 'sandbox-token',
      state: 'failed',
      reason: viewerFetchFailureReason(error),
    })
    return null
  }
  const response = result.response
  if (!response.ok) {
    logViewerNetworkEvent({
      channel: 'fetch',
      purpose: 'sandbox-token',
      state: 'response-error',
      status: response.status,
      cfRay: cfRayFrom(response),
    })
    return null
  }
  const body = result.body
  if (typeof body?.sandboxUrl !== 'string') return null
  let nextUrl = new URL(options.getTargetUrl?.() ?? targetUrl)
  const entrypointUrl = new URL(body.sandboxUrl)
  const executionEnv = {
    APP_ENV: nextUrl.hostname.endsWith(SANDBOX_DEV_SUFFIX)
      ? 'development'
      : 'production',
  }
  const currentIdentity = sandboxVersionIdentityFromHostname(
    nextUrl.hostname,
    executionEnv,
  )
  const renewedIdentity = sandboxVersionIdentityFromHostname(
    entrypointUrl.hostname,
    executionEnv,
  )
  const expectedPort =
    executionEnv.APP_ENV === 'production' ? '' : entrypointUrl.port
  if (
    (executionEnv.APP_ENV !== 'production' && expectedPort === '') ||
    !currentIdentity ||
    !renewedIdentity ||
    currentIdentity.shareableId !== shareableId ||
    renewedIdentity.shareableId !== shareableId ||
    currentIdentity.domain !== renewedIdentity.domain ||
    nextUrl.protocol !== 'https:' ||
    entrypointUrl.protocol !== 'https:' ||
    nextUrl.port !== expectedPort ||
    entrypointUrl.port !== expectedPort
  )
    return null
  const previousNext = nextUrl.searchParams.get('as_next')
  const isRenewalEntry = nextUrl.searchParams.has('__as_token')
  if (isRenewalEntry) {
    nextUrl.search = withoutSearchParameters(nextUrl.search, ['as_next'])
    if (
      body.renderType === 'static_site' &&
      previousNext?.startsWith('/') &&
      !previousNext.startsWith('//')
    ) {
      try {
        const destination = new URL(previousNext, nextUrl.origin)
        if (destination.origin === nextUrl.origin) nextUrl = destination
      } catch {
        return null
      }
    }
  }
  nextUrl.search = withoutSearchParameters(nextUrl.search, [
    '__as_token',
    '__as_cookie_check',
  ])
  entrypointUrl.hash = options.navigation
    ? nextUrl.hash
    : (options.getHash?.() ?? window.location.hash)
  if (body.renderType === 'static_site') {
    if (
      normalizeStaticSiteFramePath(nextUrl.pathname) ===
      normalizeStaticSiteFramePath(entrypointUrl.pathname)
    ) {
      nextUrl.hash = entrypointUrl.hash
    } else {
      // Redirects without a fragment inherit the request fragment. Keep a
      // subpage's destination independent of the entrypoint's outer hash.
      entrypointUrl.hash = nextUrl.hash
    }
    entrypointUrl.searchParams.set(
      'as_next',
      `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`,
    )
  }
  return entrypointUrl.href
}
