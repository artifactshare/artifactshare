import { defineConfig } from 'vitest/config'
import { resolveAlias } from './resolve-alias.js'

const SERVER_BUILD_ID = 'virtual:react-router/server-build'

export default defineConfig({
  plugins: [
    {
      name: 'unit-woff2-as-wrangler-data-module',
      enforce: 'pre' as const,
      load(id) {
        return id.endsWith('.woff2')
          ? `import { readFileSync } from 'node:fs'\nexport default new Uint8Array(readFileSync(${JSON.stringify(id)}))`
          : null
      },
    },
    {
      // Happy DOM uses Vite import analysis; allow the loader fixture's existing
      // explicit mock to resolve the Workers-only external module.
      name: 'unit-cloudflare-workers',
      resolveId(id) {
        return id === 'cloudflare:workers' ? `\0${id}` : null
      },
      load(id) {
        return id === '\0cloudflare:workers'
          ? 'throw new Error("cloudflare:workers requires an explicit mock in unit tests"); export const env = undefined'
          : null
      },
    },
    {
      name: 'unit-react-router-server-build-stub',
      resolveId(id) {
        return id === SERVER_BUILD_ID ? `\0${id}` : null
      },
      load(id) {
        return id === `\0${SERVER_BUILD_ID}`
          ? 'export const routes = {}; export const assets = {}; export const entry = {}'
          : null
      },
    },
  ],
  resolve: { alias: resolveAlias },
  test: {
    // Threads reduce full-suite runtime while retaining per-file isolation.
    pool: 'threads',
    setupFiles: ['app/test/no-host-proxy.ts'],
    include: [
      'app/**/*.test.ts',
      'app/**/*.test.tsx',
      'workers/**/*.test.ts',
      'vite.config.test.ts',
    ],
    exclude: [
      'app/**/*.browser.test.tsx',
      'app/d1-tests/**/*.test.ts',
      'app/**/*.d1.test.ts',
    ],
  },
})
