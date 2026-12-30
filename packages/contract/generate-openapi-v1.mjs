import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { openApiV1 } from './openapi-v1.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const OUTPUT = resolve(ROOT, 'apps/web/app/lib/openapi-v1.generated.json')

const text = execFileSync(
  'pnpm',
  [
    'exec',
    'vp',
    'fmt',
    '-c',
    resolve(ROOT, '.oxfmtrc.json'),
    '--stdin-filepath',
    OUTPUT,
  ],
  {
    cwd: ROOT,
    input: JSON.stringify(openApiV1('https://artifactshare.com')),
    encoding: 'utf8',
  },
)

if (!process.argv.includes('--check')) writeFileSync(OUTPUT, text)
else if (readFileSync(OUTPUT, 'utf8') !== text) {
  console.error(
    'The specification of /api/v1 is out of date. Run pnpm generate:contract-surfaces.',
  )
  process.exit(1)
}
