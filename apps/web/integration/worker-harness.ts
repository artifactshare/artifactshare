import { fileURLToPath } from 'node:url'
import type { SearchProbeDocument } from './search-index-probe'
import type {
  IndexSearchInput,
  IndexPage,
  IndexSearchResult,
} from '../app/services/search-index/query'
import { integrationWorkerConfig } from '../app/test/integration-worker-config'
import { http, HttpResponse } from 'msw/http'
import { passthrough } from 'msw/utils/passthrough'
import { integrationUnhandledFrame } from '../app/test/worker-network-policy'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { createHmac } from 'node:crypto'
import {
  partitionMigrationNames,
  rebuildBaselineUrl,
} from '../db/rebuild-baseline.mjs'

mkdirSync(new URL('../../.wrangler/integration-logs', import.meta.url), {
  recursive: true,
})
process.env.WRANGLER_LOG_PATH = fileURLToPath(
  new URL('../../.wrangler/integration-logs', import.meta.url),
)
const { createTestHarness, unstable_readConfig, unstable_splitSqlQuery } =
  await import('wrangler')

const workerFiles = `integration-${process.env.VITEST_POOL_ID ?? '0'}`
const BETTER_AUTH_SECRET = 'integration-test-only-'.repeat(3)
export const STRIPE_SECRET_KEY = ['sk', 'test', 'integration'].join('_')
export const STRIPE_WEBHOOK_SECRET = ['whsec', 'integration'].join('_')
const productionConfigUrl = new URL(
  '../build/server/wrangler.json',
  import.meta.url,
)
const integrationConfigUrl = new URL(
  `../build/server/wrangler.${workerFiles}.json`,
  import.meta.url,
)
const productionConfig = JSON.parse(
  await readFile(productionConfigUrl, 'utf8'),
) as Record<string, unknown> & {
  send_email?: Array<Record<string, unknown>>
}
if (!productionConfig.send_email?.length) {
  throw new Error('Production Worker config is missing the EMAIL binding')
}
const publicIntegration = process.env.PUBLIC_INTEGRATION === '1'
const runtimeConfig = unstable_readConfig(
  {
    config: fileURLToPath(
      new URL(
        publicIntegration
          ? '../wrangler.jsonc'
          : '../wrangler.production.jsonc',
        import.meta.url,
      ),
    ),
  },
  { hideWarnings: true },
)
const integrationConfig = integrationWorkerConfig(productionConfig, {
  ...runtimeConfig,
})
// Only the test bundle substitutes a subclass with deterministic storage gates.
// It extends the compiled production class, so every assertion exercises the deployed code.
const require = createRequire(import.meta.url)
const { build } = require(
  require.resolve('esbuild', { paths: [require.resolve('wrangler')] }),
) as typeof import('esbuild')
await build({
  entryPoints: [
    fileURLToPath(new URL('./search-index-probe.ts', import.meta.url)),
  ],
  outfile: fileURLToPath(
    new URL(
      `../build/server/search-index-probe.${workerFiles}.js`,
      import.meta.url,
    ),
  ),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'node',
  tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
  external: ['cloudflare:workers'],
  plugins: [
    {
      name: 'production-search-class',
      setup(builder) {
        builder.onResolve(
          { filter: /workers\/(workspace-search-index|app)$/ },
          () => ({ path: './index.js', external: true }),
        )
      },
    },
  ],
})
await writeFile(
  new URL(
    `../build/server/search-index-entry.${workerFiles}.js`,
    import.meta.url,
  ),
  `export * from './index.js'; export { default, WorkspaceSearchIndex } from './search-index-probe.${workerFiles}.js';`,
)
integrationConfig.main = `search-index-entry.${workerFiles}.js`
await writeFile(integrationConfigUrl, JSON.stringify(integrationConfig))
const sandboxName = unstable_readConfig(
  {
    config: fileURLToPath(
      new URL('../../sandbox/wrangler.jsonc', import.meta.url),
    ),
    ...(publicIntegration ? {} : { env: 'production' }),
  },
  { hideWarnings: true },
).name
if (!sandboxName) throw new Error('Sandbox Worker config is missing its name')
const harness = createTestHarness({
  root: fileURLToPath(new URL('..', import.meta.url)),
  workers: [
    {
      configPath: `build/server/wrangler.${workerFiles}.json`,
      vars: {
        APP_ENV: 'development',
        INTEGRATION_TEST: 'true',
        BETTER_AUTH_URL: 'http://localhost',
        DEFAULT_LOCALE: 'en',
        D1_BACKUP_ACCOUNT_ID: 'test-account',
        D1_BACKUP_DATABASE_ID: 'test-database',
      },
      secrets: {
        BETTER_AUTH_SECRET,
        D1_REST_API_TOKEN: 'test-token',
        STRIPE_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET,
      },
    },
    {
      configPath: '../og-image/wrangler.jsonc',
      ...(publicIntegration ? {} : { env: 'production' }),
    },
    {
      configPath: '../alerts/wrangler.jsonc',
      ...(publicIntegration ? {} : { env: 'production' }),
    },
    {
      configPath: '../sandbox/wrangler.jsonc',
      ...(publicIntegration ? {} : { env: 'production' }),
      vars: { APP_ENV: 'development' },
      secrets: { BETTER_AUTH_SECRET },
    },
  ],
})
export const network = setupServer()
if (typeof integrationConfig.name !== 'string')
  throw new Error('Main Worker config is missing its name')
export const worker = harness.getWorker(integrationConfig.name)
export const sandboxWorker = harness.getWorker(sandboxName)

export function searchProbe(workspace: string) {
  const call = async (
    action: string,
    point?: string,
    after?: number,
    now?: number,
    payload?: {
      input?: IndexSearchInput
      ids?: string[]
      documents?: SearchProbeDocument[]
    },
  ) => {
    const response = await worker.fetch('/__test/search-index', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace,
        action,
        point,
        after,
        now,
        ...payload,
      }),
    })
    expect(response.status, await response.clone().text()).toBe(200)
    return response.json()
  }
  return {
    queryState: (): Promise<{ changes: number; constructorChanges: number }> =>
      call('queryState'),
    seedDocuments: (documents: SearchProbeDocument[]) =>
      call('seedDocuments', undefined, undefined, undefined, { documents }),
    searchResult: (input: IndexSearchInput): Promise<IndexSearchResult> =>
      call('search', undefined, undefined, undefined, { input }),
    search: async (input: IndexSearchInput): Promise<IndexPage> => {
      const result: IndexSearchResult = await call(
        'search',
        undefined,
        undefined,
        undefined,
        { input },
      )
      if ('error' in result) throw new Error(result.error.code)
      return result
    },
    groupMembers: (
      input: IndexSearchInput,
      ids: string[],
    ): Promise<IndexPage> =>
      call('groupMembers', undefined, undefined, undefined, { input, ids }),
    details: (
      input: IndexSearchInput,
      ids: string[],
    ): Promise<
      Array<{
        id: string
        path: string
        excerpt: string
        hasBody: boolean
        matchedKeywords: string[]
      }>
    > => call('details', undefined, undefined, undefined, { input, ids }),
    detailsSearches: (
      input: IndexSearchInput,
      ids: string[],
    ): Promise<{ rows: unknown[]; searches: number }> =>
      call('detailsSearches', undefined, undefined, undefined, { input, ids }),
    sync: (_workspace?: string) => call('sync'),
    ensureSchema: () => call('ensureSchema'),
    attemptSync: (_workspace?: string) => call('attemptSync'),
    resume: () => call('resume'),
    pause: (point: string) => call('pause', point),
    reached: (point: string) => call('reached', point),
    release: (point: string) => call('release', point),
    fail: (point: string, after?: number) => call('fail', point, after),
    resumeAt: (now: number) => call('resumeAt', undefined, undefined, now),
    nextAlarm: () => call('nextAlarm'),
    listCount: () => call('listCount'),
  }
}

export function sessionCookie(token: string): string {
  const signature = createHmac('sha256', BETTER_AUTH_SECRET)
    .update(token)
    .digest('base64')
  return `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`
}

export function cachedSessionCookies(args: {
  token: string
  userId: string
  email: string
  name: string
  workspaceId: string
}): string {
  const session = {
    session: {
      id: `session-${args.userId}`,
      token: args.token,
      userId: args.userId,
      expiresAt: '2099-01-01T00:00:00.000Z',
      createdAt: '2026-07-30T00:00:00.000Z',
      updatedAt: '2026-07-30T00:00:00.000Z',
    },
    user: {
      id: args.userId,
      email: args.email,
      emailVerified: true,
      name: args.name,
      image: null,
      createdAt: '2026-07-30T00:00:00.000Z',
      updatedAt: '2026-07-30T00:00:00.000Z',
      workspaceId: args.workspaceId,
      locale: null,
    },
    updatedAt: Date.parse('2026-07-30T00:00:00.000Z'),
    version: '1',
  }
  const expiresAt = Date.now() + 5 * 60_000
  const signature = createHmac('sha256', BETTER_AUTH_SECRET)
    .update(JSON.stringify({ ...session, expiresAt }))
    .digest('base64url')
  const data = Buffer.from(
    JSON.stringify({ session, expiresAt, signature }),
  ).toString('base64url')
  return `${sessionCookie(args.token)}; better-auth.session_data=${data}`
}

export async function seedRuntimeUser(args: {
  workspaceId: string
  userId: string
  email: string
  name: string
  sessionToken: string
}) {
  const env = await worker.getEnv()
  const now = '2026-07-30T00:00:00.000Z'
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO workspaces (
        id, hd, name, created_at, plan,
        self_upload_enabled, storage_used_bytes, storage_updated_at
      ) VALUES (?, NULL, ?, ?, 'free', 1, 0, ?)`,
    ).bind(args.workspaceId, `${args.name} workspace`, now, now),
    env.DB.prepare(
      `INSERT INTO users (
        id, email, email_verified, name, created_at, updated_at, workspace_id
      ) VALUES (?, ?, 1, ?, ?, ?, ?)`,
    ).bind(args.userId, args.email, args.name, now, now, args.workspaceId),
    env.DB.prepare(
      `INSERT INTO workspace_members (
        workspace_id, user_id, role, status, created_at, updated_at
      ) VALUES (?, ?, 'owner', 'active', ?, ?)`,
    ).bind(args.workspaceId, args.userId, now, now),
    env.DB.prepare(
      `INSERT INTO sessions (
        id, user_id, token, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z', ?, ?)`,
    ).bind(`session-${args.userId}`, args.userId, args.sessionToken, now, now),
  ])
}

async function applyProductionD1Schema() {
  const [env, baseline] = await Promise.all([
    worker.getEnv(),
    readFile(rebuildBaselineUrl, 'utf8'),
  ])
  await env.DB.batch(
    unstable_splitSqlQuery(baseline).map((sql) => env.DB.prepare(sql)),
  )
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    )`,
  ).run()
  const { baselineAndEarlier: migrationNames } = partitionMigrationNames(
    await readdir(new URL('../db/migrations', import.meta.url)),
  )
  await env.DB.batch(
    migrationNames.map((name) =>
      env.DB.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name),
    ),
  )
  await worker.applyD1Migrations('DB')
}

export function sandboxUrlFromHtml(html: string, shareableId: string): URL {
  const escaped = new RegExp(
    `https://a-${shareableId}--v-[a-f0-9]+\\.usercontent\\.localhost:5174/(?:\\\\.|[^"'\\s<])*`,
  ).exec(html)?.[0]
  if (!escaped) throw new Error('Viewer response did not include sandbox URL')
  const decoded = JSON.parse(`"${escaped.replaceAll('&amp;', '&')}"`) as string
  return new URL(decoded)
}

export function waitForPresence(
  socket: WebSocket,
  expectedUserIds: string[],
): Promise<void> {
  const expected = [...expectedUserIds].sort().join(',')
  return waitForLiveMessage(socket, (message) => {
    const users = message.users as Array<{ id: string }> | undefined
    return (
      message.type === 'presence' &&
      users
        ?.map((user) => user.id)
        .sort()
        .join(',') === expected
    )
  }).then(() => undefined)
}

export function waitForLiveMessage(
  socket: WebSocket,
  predicate: (message: Record<string, unknown>) => boolean,
  timeoutMs = 2_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as Record<string, unknown>
      if (!predicate(message)) return
      clearTimeout(timeout)
      socket.removeEventListener('message', onMessage)
      resolve(message)
    }
    const timeout = setTimeout(() => {
      socket.removeEventListener('message', onMessage)
      reject(new Error('Timed out waiting for live message'))
    }, timeoutMs)
    socket.addEventListener('message', onMessage)
  })
}

function installTailHandler() {
  network.use(
    http.get(
      'https://tail.developers.workers.dev/:id',
      () => new HttpResponse(null, { status: 204 }),
    ),
    http.get(/\/cdn-cgi\/platform-proxy$/, () => passthrough()),
  )
}

beforeAll(async () => {
  network.listen({
    onUnhandledFrame: integrationUnhandledFrame,
  })
  await harness.listen()
})

beforeEach(async () => {
  installTailHandler()
  await applyProductionD1Schema()
})

afterEach(async (context) => {
  if (context.task.result?.state === 'fail') {
    await harness.debug()
    console.error(JSON.stringify(harness.getLogs(), null, 2))
  }
  await harness.reset()
  network.resetHandlers()
})

afterAll(async () => {
  network.close()
  await harness.close()
})
