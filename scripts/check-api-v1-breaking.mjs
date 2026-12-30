import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const SPECIFICATION = 'apps/web/app/lib/openapi-v1.generated.json'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

export function breakingChanges(before, after) {
  const folder = mkdtempSync(join(tmpdir(), 'api-v1-'))
  try {
    const files = [before, after].map((text, index) => {
      const file = join(folder, `${index}.json`)
      writeFileSync(file, text)
      return file
    })
    const { status, stdout, stderr, error } = spawnSync(
      'pnpm',
      ['exec', 'oasdiff', 'breaking', ...files, '--fail-on', 'WARN'],
      { encoding: 'utf8' },
    )
    if (error) throw error
    if (status === 0) return null
    if (status === 1) return stdout
    throw new Error(`oasdiff failed with ${status}: ${stderr}`)
  } finally {
    rmSync(folder, { recursive: true })
  }
}

function main() {
  const base =
    process.env.AGENT_RATCHET_BASE || git('merge-base', 'origin/main', 'HEAD')
  if (!git('ls-tree', '--name-only', base, SPECIFICATION)) return
  const found = breakingChanges(
    git('show', `${base}:${SPECIFICATION}`),
    readFileSync(SPECIFICATION, 'utf8'),
  )
  if (!found) return
  console.error(
    `${found}\nInstalled apps call /api/v1 and cannot be updated together with the server. Add a new operation beside the old one instead.`,
  )
  process.exit(1)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
