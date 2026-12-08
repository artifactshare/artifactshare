import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test, vi } from 'vitest'
import { matchRoutes, type RouteObject } from 'react-router'
import { discoverRoutes } from '~/routes'
import { meta as activityMeta } from './_protected/projects.$id.activity'
import { meta as filesMeta } from './_protected/projects.$id.files'

vi.mock('cloudflare:workers', () => ({ env: {} }))

type RouteEntry = ReturnType<typeof discoverRoutes>[number]

const APP_DIR = fileURLToPath(new URL('..', import.meta.url))

function toRouteObject(route: RouteEntry): RouteObject {
  const handle = { file: route.file }
  return route.index
    ? { id: route.id, path: route.path, index: true, handle }
    : {
        id: route.id,
        path: route.path,
        handle,
        children: route.children?.map(toRouteObject),
      }
}

const routes = discoverRoutes(false).map(toRouteObject)

/** Signed-in and sign-in pages whose tab, history entry and announcement need a name. */
const TITLED_PAGES = [
  '/',
  '/recent',
  '/files',
  '/projects',
  '/search?q=plan',
  '/projects/p1',
  '/projects/p1/files',
  '/projects/p1/activity',
  '/projects/archived',
  '/access-requests',
  '/settings',
  '/settings/general',
  '/settings/tokens',
  '/settings/analytics',
  '/settings/bots',
  '/settings/activity',
  '/settings/external-access',
  '/settings/integrations',
  '/settings/billing',
  '/settings/inventory/projects',
  '/settings/inventory/artifacts',
  '/sign-in',
  '/device',
  '/consent',
]

const exportsMeta = (file: string) =>
  /^export (const|function) meta\b/m.test(
    readFileSync(`${APP_DIR}${file}`, 'utf8'),
  )

describe('page titles', () => {
  test.each(TITLED_PAGES)('%s names its page in the document title', (url) => {
    const matches = matchRoutes(routes, url.split('?')[0] ?? url) ?? []
    const leaf = matches.at(-1)?.route.handle as { file: string } | undefined

    expect(leaf && exportsMeta(leaf.file)).toBe(true)
  })
})

describe('project sub-page titles', () => {
  const matches = [{ id: 'root', loaderData: { locale: 'ja' } }]
  const loaderData = { ctx: { projectName: 'Launch' } }

  test.each([
    ['files', filesMeta, 'ファイル · Launch · Artifact Share'],
    ['activity', activityMeta, '動きの履歴 · Launch · Artifact Share'],
  ] as const)('the %s tab names itself and its project', (_, meta, title) => {
    expect(meta({ matches, loaderData } as never)).toEqual([{ title }])
  })
})
