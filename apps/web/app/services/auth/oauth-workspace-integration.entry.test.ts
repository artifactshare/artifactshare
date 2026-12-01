import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, test } from 'vitest'

const appRoot = fileURLToPath(new URL('../..', import.meta.url))
const entry = fileURLToPath(
  new URL('./oauth-workspace-integration.server.ts', import.meta.url),
)

const plainNodeResolver = `
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const appRoot = ${JSON.stringify(appRoot)}
function moduleFile(path) {
  return [path + '.ts', join(path, 'index.ts')].find((file) => existsSync(file))
}
export function resolve(specifier, context, nextResolve) {
  const path = specifier.startsWith('~/')
    ? join(appRoot, specifier.slice(2))
    : specifier.startsWith('.') && context.parentURL
      ? fileURLToPath(new URL(specifier, context.parentURL))
      : null
  const file = path && moduleFile(path)
  if (file) return { url: pathToFileURL(file).href, shortCircuit: true }
  return nextResolve(specifier, context)
}
`

const importEntry = `
import { register } from 'node:module'
register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(plainNodeResolver)}))
const service = await import(${JSON.stringify(pathToFileURL(entry).href)})
process.stdout.write(JSON.stringify(Object.keys(service).sort()))
`

describe('OAuth workspace integration entry', () => {
  test('loads in plain Node with app paths resolved to a .ts file or a directory index.ts', () => {
    const exported = execFileSync(
      process.execPath,
      ['--input-type=module', '--eval', importEntry],
      { cwd: appRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    expect(JSON.parse(exported)).toEqual(
      expect.arrayContaining([
        'applyOAuthWorkspaceIntegration',
        'planOAuthWorkspaceIntegration',
      ]),
    )
  }, 30_000)
})
