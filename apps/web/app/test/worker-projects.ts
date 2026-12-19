import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createTestServer } from '@cloudflare/test-server'
import { bindings } from 'cf/config'

const projects = {
  web: '@artifactshare/web',
  sandbox: '@artifactshare/sandbox',
  'og-image': '@artifactshare/og-image',
  alerts: '@artifactshare/alerts',
} as const

export const SKILL_RUNNER_WORKER = 'artifactshare-skill-runner-public-preview'

export function publicBuild(projectDir: string, packageName: string) {
  const configFile = `${projectDir}/.cloudflare/output/v1/workers/default/worker.config.json`
  let name: unknown
  try {
    name = JSON.parse(readFileSync(configFile, 'utf8')).name
  } catch {
    name = undefined
  }
  if (typeof name !== 'string' || !name.endsWith('-public-preview')) {
    throw new Error(
      `${configFile} is missing or not a public build. Run \`pnpm --filter ${packageName} build\` first.`,
    )
  }
  return { projectDir, name }
}

export function publicWorkerProject(project: keyof typeof projects) {
  return publicBuild(
    fileURLToPath(new URL(`../../../${project}`, import.meta.url)),
    projects[project],
  )
}

function textBindings(values: Record<string, string> = {}) {
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, bindings.text(value)]),
  )
}

export function createPublicTopology(options: {
  appProjectDir?: string
  app?: Record<string, string>
  sandbox?: Record<string, string>
}) {
  const app = options.appProjectDir
    ? publicBuild(options.appProjectDir, projects.web)
    : publicWorkerProject('web')
  const sandbox = publicWorkerProject('sandbox')
  const server = createTestServer({
    remoteBindings: false,
    containers: false,
    workers: [
      { projectDir: app.projectDir, envOverrides: textBindings(options.app) },
      { projectDir: publicWorkerProject('og-image').projectDir },
      { projectDir: publicWorkerProject('alerts').projectDir },
      {
        projectDir: sandbox.projectDir,
        envOverrides: textBindings(options.sandbox),
      },
      {
        miniflareConfig: {
          name: SKILL_RUNNER_WORKER,
          compatibilityDate: '2026-12-10',
          manifest: {
            mainModule: 'index.js',
            modules: {
              'index.js': {
                type: 'esm',
                contents:
                  'export default { fetch: () => new Response(null, { status: 503 }) }',
              },
            },
          },
        },
      },
    ],
  })
  return { server, appName: app.name, sandboxName: sandbox.name }
}
