import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import test from 'node:test'
import { parseSync } from 'oxc-parser'
import plugin, {
  isClientReachableScope,
  SERVER_MODULE_MESSAGE,
  serverValueImports,
} from './server-module-lint-plugin.mjs'
import { lintFixtureClientPrefix } from './lib/lint-fixture-paths.mjs'

const root = resolve(import.meta.dirname, '..')

const DEVICE_ROUTE_FIXTURE = `import { userContext } from './context'
import { loadAgentApprovalContext } from './cli-device-authority.server'

type LoaderArgs = { context: { get: (key: unknown) => unknown } }

export function loader({ context }: LoaderArgs) {
  const user = context.get(userContext)
  return { signedIn: Boolean(user), agentApproval: null }
}

export default function DevicePage() {
  return <main>device</main>
}
`

function reportedLines(source, lang = 'tsx') {
  const program = parseSync(`example.${lang}`, source, { lang }).program
  return serverValueImports(program).map(
    (node) => source.slice(0, node.start).split('\n').length,
  )
}

function lintFixture(source) {
  const directory = mkdtempSync(
    join(root, lintFixtureClientPrefix('server-module')),
  )
  try {
    const file = join(directory, 'device.tsx')
    writeFileSync(file, source)
    const result = spawnSync(
      'pnpm',
      ['exec', 'vp', 'lint', '-c', '.oxlintrc.json', '-f', 'json', file],
      { cwd: root, encoding: 'utf8' },
    )
    const output = result.stdout + result.stderr
    assert.ok([0, 1].includes(result.status), output)
    const report = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')))
    return report.diagnostics
      .filter((diagnostic) => diagnostic.filename === relative(root, file))
      .map((diagnostic) => ({
        code: diagnostic.code,
        line: diagnostic.labels[0].span.line,
        message: diagnostic.message,
      }))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('scope covers client directories and leaves server and test files out', () => {
  for (const file of [
    'apps/web/app/components/app/panel.tsx',
    'apps/web/app/hooks/use-t.ts',
    'apps/web/app/lib/utils.ts',
    'apps/web/app/routes/device.tsx',
    'apps/web/app/routes/a.$id/+components/viewer-chrome.tsx',
    'apps/web/app/viewers/pdf/controller.ts',
    'apps/web/app/i18n/messages.ts',
    'apps/web/app/guides/search.tsx',
    'apps/web/app/updates/index.ts',
    'apps/web/app/legal/terms.ts',
  ])
    assert.equal(isClientReachableScope(file), true, file)
  for (const file of [
    'apps/web/app/routes/a.$id/+loader.server.ts',
    'apps/web/app/lib/markdown-renderer.server.ts',
    'apps/web/app/routes/device.test.tsx',
    'apps/web/app/lib/plan-tier.spec.ts',
    'apps/web/app/test/open-shareable-mock.ts',
    'apps/web/app/d1-tests/events.ts',
    'apps/web/app/services/shareables.server.ts',
    'apps/web/app/modules/access/facts.ts',
    'apps/web/app/middleware/auth.ts',
    'apps/web/app/services/mcp/tools.server.ts',
    'apps/web/workers/app.ts',
    'apps/web/app/routes/styles.css',
  ])
    assert.equal(isClientReachableScope(file), false, file)
})

test('reports a value import the client build keeps', () => {
  assert.deepEqual(reportedLines(DEVICE_ROUTE_FIXTURE), [2])
  assert.deepEqual(
    reportedLines(`import { listFiles } from '~/services/files.server'
export function Panel() {
  return <ul>{listFiles().length}</ul>
}
`),
    [1],
  )
  assert.deepEqual(
    reportedLines(`import { listFiles } from '~/services/files.server'
function describeFiles() {
  return listFiles()
}
export function loader() {
  return describeFiles()
}
export function Panel() {
  return <p>{describeFiles()}</p>
}
`),
    [1],
  )
  assert.deepEqual(
    reportedLines(`export { somethingElse } from './work.server'
`),
    [1],
  )
  assert.deepEqual(
    reportedLines(`export * from './work.server'
`),
    [1],
  )
  assert.deepEqual(
    reportedLines(`export function Panel() {
  return import('./work.server')
}
`),
    [2],
  )
  assert.deepEqual(
    reportedLines(`import { listFiles } from '~/services/.server/files'
export function Panel() {
  return <p>{listFiles()}</p>
}
`),
    [1],
  )
})

test('allows a type import, a server export and the code only a server export reaches', () => {
  assert.deepEqual(
    reportedLines(`import type { FileRow } from '~/services/files.server'
export function Panel({ row }: { row: FileRow }) {
  return <p>{row.name}</p>
}
`),
    [],
  )
  assert.deepEqual(
    reportedLines(`import { type FileRow, listFiles } from '~/services/files.server'
export function loader() {
  const rows: FileRow[] = listFiles()
  return rows
}
`),
    [],
  )
  assert.deepEqual(
    reportedLines(`import { listFiles } from '~/services/files.server'
function readFiles() {
  return listFiles()
}
export async function action() {
  return readFiles()
}
export function Panel() {
  return <p>panel</p>
}
`),
    [],
  )
  assert.deepEqual(
    reportedLines(`import { noStore } from '~/services/response.server'
export const middleware = [noStore]
`),
    [],
  )
  assert.deepEqual(
    reportedLines(`import { cacheHeaders } from '~/services/headers.server'
const headers = cacheHeaders
export { headers }
export default function Page() {
  return <p>page</p>
}
`),
    [],
  )
  assert.deepEqual(
    reportedLines(`export { loader } from './+loader.server'
export default function Page() {
  return <p>page</p>
}
`),
    [],
  )
  assert.deepEqual(
    reportedLines(`export async function loader() {
  const { loader: inner } = await import('./+loader.server')
  return inner()
}
export default function Page() {
  return <p>page</p>
}
`),
    [],
  )
  assert.deepEqual(
    reportedLines(`import { listFiles } from '~/services/files.server'
type Rows = Awaited<ReturnType<typeof listFiles>>
export function loader() {
  return { rows: listFiles() }
}
export default function Page({ rows }: { rows: Rows }) {
  return <p>{rows.length}</p>
}
`),
    [],
  )
})

test('the configured lint reports the device route case through both rules', () => {
  const reported = lintFixture(DEVICE_ROUTE_FIXTURE)
  const server = reported.filter((diagnostic) =>
    /server-module[(/]no-client-value-import/.test(diagnostic.code),
  )
  assert.deepEqual(
    server.map(({ line }) => line),
    [2],
  )
  assert.equal(server[0].message, SERVER_MODULE_MESSAGE)
  const unused = reported.filter((diagnostic) =>
    /unused-import[(/]no-unused-imports/.test(diagnostic.code),
  )
  assert.deepEqual(
    unused.map(({ line }) => line),
    [2],
  )
})

assert.equal(plugin.meta.name, 'server-module')
