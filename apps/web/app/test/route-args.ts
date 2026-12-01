import { RouterContextProvider } from 'react-router'
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  Params,
} from 'react-router'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { SessionUser } from '~/lib/user'
import {
  authSourceContext,
  cliAuthorityContext,
  ctxContext,
  linkDomainContext,
  userContext,
} from '~/middleware/context'

export type RouteContextInit = {
  user?: SessionUser | null
  authSource?: 'cookie' | 'bearer' | null
  cliAuthority?: CliAuthority | null
  linkDomain?: { shareableId: string } | null
  ctx?: ExecutionContext
}

/** An `ExecutionContext` that records what the route deferred. */
export function recordingExecutionContext() {
  const deferred: Promise<unknown>[] = []
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      deferred.push(promise)
    },
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext
  return { ctx, deferred }
}

/**
 * The context object the auth middleware hands a route, built from the real
 * contexts so `requireUser` and `getCliAuthority` run for real.
 */
export function routeContext(init: RouteContextInit = {}) {
  const context = new RouterContextProvider()
  context.set(userContext, init.user ?? null)
  context.set(authSourceContext, init.authSource ?? null)
  context.set(cliAuthorityContext, init.cliAuthority ?? null)
  context.set(linkDomainContext, init.linkDomain ?? null)
  context.set(ctxContext, init.ctx ?? recordingExecutionContext().ctx)
  return context
}

/**
 * The normalized URL the framework passes as the `url` argument: the Single
 * Fetch `.data` suffix and the `_routes` filter are stripped, and `index`
 * keeps only its non-empty values.
 */
export function routerUrl(requestUrl: string | URL) {
  const url = new URL(requestUrl)
  url.pathname = url.pathname.endsWith('/_.data')
    ? url.pathname.replace(/_\.data$/, '')
    : url.pathname.replace(/\.data$/, '')
  const search = new URLSearchParams(url.search)
  search.delete('_routes')
  const indexValues = search.getAll('index').filter(Boolean)
  search.delete('index')
  for (const value of indexValues) search.append('index', value)
  const serialized = search.toString()
  url.search = serialized ? `?${serialized}` : ''
  url.hash = ''
  return url
}

export type RouteArgsInit = RouteContextInit & {
  request?: Request
  url?: string
  params?: Params
  pattern?: string
  context?: RouterContextProvider
}

function routeArgs(init: RouteArgsInit, fallbackMethod: 'GET' | 'POST') {
  const request =
    init.request ??
    new Request(init.url ?? 'https://artifactshare.test/', {
      method: fallbackMethod,
    })
  const url = routerUrl(request.url)
  return {
    request,
    url,
    pattern: init.pattern ?? url.pathname,
    params: init.params ?? {},
    context: init.context ?? routeContext(init),
  }
}

export function loaderArgs(init: RouteArgsInit = {}): LoaderFunctionArgs {
  return routeArgs(init, 'GET')
}

export function actionArgs(init: RouteArgsInit = {}): ActionFunctionArgs {
  return routeArgs(init, 'POST')
}
