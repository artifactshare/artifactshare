import { bindings, defineConfig } from 'cf/config'

const worker = {
  compatibilityDate: '2026-12-10',
  compatibilityFlags: ['nodejs_compat'],
  entrypoint: '../web/workers/og-image.ts',
  workersDev: false,
  previewUrls: false,
}

export default defineConfig((ctx) =>
  ctx.mode === 'production'
    ? {
        worker: {
          ...worker,
          name: 'artifactshare-og-image',
          env: {
            APP_ENV: bindings.text('production'),
            DEFAULT_LOCALE: bindings.text('en'),
            SLACK_PREVIEW_FONT_KV: bindings.kv({
              id: 'dfc62ed547734ecfa3f63d1f0850bbb0',
            }),
          },
        },
      }
    : {
        worker: {
          ...worker,
          name: 'artifactshare-og-image-public-preview',
          env: {
            APP_ENV: bindings.text('development'),
            DEFAULT_LOCALE: bindings.text('en'),
            SLACK_PREVIEW_FONT_KV: bindings.kv({
              id: '00000000000000000000000000000000',
            }),
          },
        },
      },
)
