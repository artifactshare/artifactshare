import { fileURLToPath } from 'node:url'
import { createTestServer } from '@cloudflare/test-server'
import type { TestServer } from '@cloudflare/test-server'
import type { D1Binding, R2Binding } from 'cf/config'

export const D1_MIGRATIONS = {
  dir: fileURLToPath(new URL('../../db/migrations', import.meta.url)),
}

export function createD1TestServer() {
  return createTestServer({
    remoteBindings: false,
    workers: [
      {
        miniflareConfig: {
          name: 'd1-tests',
          compatibilityDate: '2026-12-10',
          compatibilityFlags: ['nodejs_compat'],
          manifest: {
            mainModule: 'index.js',
            modules: {
              'index.js': {
                type: 'esm',
                contents:
                  'export default { fetch: () => new Response(null, { status: 404 }) }',
              },
            },
          },
          env: {
            DB: {
              type: 'd1',
              name: 'd1-tests',
              id: '00000000-0000-0000-0000-000000000000',
            },
            BUCKET: { type: 'r2', name: 'd1-tests' },
          },
        },
      },
    ],
  })
}

type D1TestConfig = {
  default: { worker: { env: { DB: D1Binding; BUCKET: R2Binding } } }
}

export function d1TestWorker(server: TestServer) {
  return server.getWorker<D1TestConfig>()
}
