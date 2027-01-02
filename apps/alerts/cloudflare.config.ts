import { bindings, defineConfig, triggers } from 'cf/config'

const worker = {
  compatibilityDate: '2026-12-10',
  compatibilityFlags: ['nodejs_compat'],
  entrypoint: '../web/workers/alerts.ts',
  workersDev: false,
  previewUrls: false,
}

export default defineConfig((ctx) =>
  ctx.mode === 'production'
    ? {
        worker: {
          ...worker,
          name: 'artifactshare-alerts',
          observability: {
            enabled: true,
            redactQueryString: true,
            logs: { enabled: true, invocationLogs: false },
          },
          triggers: [triggers.scheduled({ schedule: '0 0 * * *' })],
          env: {
            SLACK_ALERT_WEBHOOK_URL: bindings.secret(),
            APP_ENV: bindings.text('production'),
            ALERT_STATE: bindings.kv({
              id: '7c8ca95cfc374bf4bb5e26e8d6093230',
            }),
          },
        },
      }
    : {
        worker: {
          ...worker,
          name: 'artifactshare-alerts-public-preview',
          env: {
            APP_ENV: bindings.text('development'),
            ALERT_STATE: bindings.kv({
              id: '00000000000000000000000000000000',
            }),
          },
        },
      },
)
