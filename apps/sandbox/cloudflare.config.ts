import { bindings, defineConfig, triggers } from 'cf/config'

const worker = {
  compatibilityDate: '2026-12-10',
  compatibilityFlags: ['nodejs_compat'],
  entrypoint: '../web/workers/sandbox.ts',
  workersDev: false,
  observability: { enabled: true, redactQueryString: true },
  assets: { runWorkerFirst: true },
}

export default defineConfig((ctx) =>
  ctx.mode === 'production'
    ? {
        worker: {
          ...worker,
          name: 'artifactshare-sandbox',
          previewUrls: true,
          domains: ['sandbox.artifactshare.com'],
          triggers: [
            triggers.fetch({
              pattern: '*.artifactshareusercontent.com/*',
              zone: 'artifactshareusercontent.com',
            }),
            triggers.fetch({
              pattern: '*.sandbox.artifactshare.com/*',
              zone: 'artifactshare.com',
            }),
          ],
          env: {
            BETTER_AUTH_SECRET: bindings.secret(),
            APP_ENV: bindings.text('production'),
            DEFAULT_LOCALE: bindings.text('en'),
            BETTER_AUTH_URL: bindings.text('https://artifactshare.com'),
            DB: bindings.d1({
              name: 'artifactshare',
              id: '918da770-3045-43d2-ac95-6198407ab396',
            }),
            BUCKET: bindings.r2({ name: 'artifactshare-artifacts' }),
            FLAGS: bindings.flagship({
              id: 'b3bce395-ac9b-48d9-9f53-8a30e76dd505',
            }),
            WORKSPACE_ACCESS_LOG: bindings.durableObject({
              worker: 'artifactshare',
              exportName: 'WorkspaceAccessLog',
            }),
            PDFJS_ASSETS: bindings.assets(),
          },
        },
      }
    : {
        worker: {
          ...worker,
          name: 'artifactshare-sandbox-public-preview',
          previewUrls: false,
          env: {
            BETTER_AUTH_SECRET: bindings.secret(),
            APP_ENV: bindings.text('development'),
            DEFAULT_LOCALE: bindings.text('en'),
            BETTER_AUTH_URL: bindings.text('https://localhost:5173'),
            DEV_APP_PORT: bindings.text(''),
            DB: bindings.d1({
              name: 'artifactshare-local',
              id: '00000000-0000-4000-8000-000000000000',
            }),
            BUCKET: bindings.r2({ name: 'artifactshare-local-artifacts' }),
            WORKSPACE_ACCESS_LOG: bindings.durableObject({
              worker: 'artifactshare-public-preview',
              exportName: 'WorkspaceAccessLog',
            }),
            PDFJS_ASSETS: bindings.assets(),
          },
        },
      },
)
