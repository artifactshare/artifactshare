import {
  bindings,
  defineConfig,
  defineContainer,
  exports,
  triggers,
} from 'cf/config'

function topology(name: string, containerName: string, bucket: string) {
  const container = defineContainer({
    name: containerName,
    schedulingPolicy: 'durable-object',
    images: {
      runner: { dockerfile: '../web/containers/skill-runner/Dockerfile' },
    },
  })
  return {
    worker: {
      name,
      compatibilityDate: '2026-12-10',
      compatibilityFlags: ['nodejs_compat'],
      entrypoint: '../web/workers/skill-runner.ts',
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      triggers: [triggers.scheduled({ schedule: '17 * * * *' })],
      env: {
        APP_ENV: bindings.text(
          name === 'artifactshare-skill-runner' ? 'production' : 'development',
        ),
        BUCKET: bindings.r2({ name: bucket }),
        SKILL_RUN_GATE: bindings.durableObject({
          worker: name,
          exportName: 'SkillRunGate',
        }),
        SKILL_SCRIPT_CONTAINER: bindings.durableObject({
          worker: name,
          exportName: 'SkillScriptContainer',
        }),
      },
      exports: {
        SkillRunGate: exports.durableObject({ storage: 'sqlite' }),
        SkillScriptContainer: exports.durableObject({
          storage: 'sqlite',
          container,
        }),
      },
    },
    containers: [container],
  }
}

export default defineConfig((ctx) =>
  ctx.mode === 'production'
    ? topology(
        'artifactshare-skill-runner',
        'artifactshare-skill-runner-skillscriptcontainer-production',
        'artifactshare-artifacts',
      )
    : topology(
        'artifactshare-skill-runner-public-preview',
        'artifactshare-skill-runner-public-preview-skillscriptcontainer',
        'artifactshare-local-artifacts',
      ),
)
