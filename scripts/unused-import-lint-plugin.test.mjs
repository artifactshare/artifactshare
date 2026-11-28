import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import test from 'node:test'
import { parseSync } from 'oxc-parser'
import plugin, {
  UNUSED_IMPORT_MESSAGE,
  unusedImports,
} from './unused-import-lint-plugin.mjs'
import { lintFixturePrefix } from './lib/lint-fixture-paths.mjs'

const root = resolve(import.meta.dirname, '..')

const FIXTURE = `import './side-effect'
import { useMemo, useState } from 'react'
import type { ReactNode, Stats } from './shapes'
import { join } from 'node:path'
import platform from 'node:os'
import * as fileUrl from 'node:url'
import { length } from './sizes'
export function Component({ children }: { children: ReactNode }) {
  const [value] = useState(0)
  const doubled = useMemo(() => value * 2, [value])
  return <div data-value={doubled}>{children}</div>
}
export const platformName: string = platform.platform()
export const href = fileUrl.pathToFileURL('/tmp').href
export const measured = { length: 1 }
export const size = measured.length
export type Described = Stats
`

const EXPECTED_FIXTURE_REPORTS = ['join', 'length']

function reportedNames(source, lang = 'tsx') {
  const program = parseSync(`example.${lang}`, source, { lang }).program
  return unusedImports(program).map(({ name }) => name)
}

function lintFixture(flags) {
  const directory = mkdtempSync(join(root, lintFixturePrefix('unused-import')))
  try {
    const file = join(directory, 'example.tsx')
    writeFileSync(file, FIXTURE)
    const result = spawnSync(
      'pnpm',
      [
        'exec',
        'vp',
        'lint',
        '-c',
        '.oxlintrc.json',
        ...flags,
        '-f',
        'json',
        file,
      ],
      { cwd: root, encoding: 'utf8' },
    )
    const output = result.stdout + result.stderr
    assert.ok([0, 1].includes(result.status), output)
    const report = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')))
    return report.diagnostics.filter(
      (diagnostic) => diagnostic.filename === relative(root, file),
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('reports an import no reference in the file uses', () => {
  assert.deepEqual(
    reportedNames(`import { join, resolve } from 'node:path'
export const path = resolve('/tmp')
`),
    ['join'],
  )
  assert.deepEqual(
    reportedNames(`import type { Stats } from 'node:fs'
export const size = 1
`),
    ['Stats'],
  )
  assert.deepEqual(
    reportedNames(`import platform, { arch } from 'node:os'
export const named = arch()
`),
    ['platform'],
  )
})

test('keeps a side-effect import, a type use, a JSX use and a namespace member use', () => {
  assert.deepEqual(reportedNames(`import './register'\n`), [])
  assert.deepEqual(
    reportedNames(`import { Stats } from 'node:fs'
export type Described = Stats
`),
    [],
  )
  assert.deepEqual(
    reportedNames(`import { Button } from './button'
export const element = <Button.Root />
`),
    [],
  )
  assert.deepEqual(
    reportedNames(`import * as path from 'node:path'
export const joined = path.join('a', 'b')
`),
    [],
  )
  assert.deepEqual(
    reportedNames(`import { value } from './value'
export { value }
`),
    [],
  )
})

test('reports a name that only a property key, a member name or a re-export source uses', () => {
  assert.deepEqual(
    reportedNames(`import { length } from './sizes'
export const measured = { length: 2 }
`),
    ['length'],
  )
  assert.deepEqual(
    reportedNames(`import { join } from 'node:path'
export const joined = ['a'].join('/')
`),
    ['join'],
  )
  assert.deepEqual(
    reportedNames(`import type { Stats } from './shapes'
export type { Stats } from './shapes'
`),
    ['Stats'],
  )
})

test('a binding a local declaration shadows counts as a use', () => {
  assert.deepEqual(
    reportedNames(`import { helper } from './helper'
export function run(helper: () => void) {
  return helper()
}
`),
    [],
  )
})

test('the configured lint reports the fixture, and the built-in rule agrees', () => {
  const reported = lintFixture([]).filter((diagnostic) =>
    /unused-import[(/]no-unused-imports/.test(diagnostic.code),
  )
  assert.deepEqual(
    reported.map((diagnostic) => diagnostic.message.split("'")[1]).sort(),
    EXPECTED_FIXTURE_REPORTS,
  )
  for (const diagnostic of reported)
    assert.ok(diagnostic.message.endsWith(UNUSED_IMPORT_MESSAGE))
  const builtIn = lintFixture(['-D', 'no-unused-vars']).filter(
    (diagnostic) =>
      /no-unused-vars/.test(diagnostic.code) &&
      /imported but never used/.test(diagnostic.message),
  )
  const span = (diagnostic) =>
    `${diagnostic.labels[0].span.line}:${diagnostic.labels[0].span.column}`
  assert.deepEqual(reported.map(span).sort(), builtIn.map(span).sort())
})

assert.equal(plugin.meta.name, 'unused-import')
