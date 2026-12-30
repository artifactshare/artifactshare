import { readFileSync, writeFileSync } from 'node:fs'
import { openApiV1 } from './openapi-v1.ts'

const OUTPUT = new URL(
  '../../apps/web/app/lib/openapi-v1.generated.json',
  import.meta.url,
)
const text = `${JSON.stringify(openApiV1('https://artifactshare.com'), null, 2)}\n`

if (!process.argv.includes('--check')) writeFileSync(OUTPUT, text)
else if (
  JSON.stringify(JSON.parse(readFileSync(OUTPUT, 'utf8'))) !==
  JSON.stringify(JSON.parse(text))
) {
  console.error(
    'The specification of /api/v1 is out of date. Run pnpm generate:contract-surfaces.',
  )
  process.exit(1)
}
