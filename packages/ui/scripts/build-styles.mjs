import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const shadcnCss = require.resolve('shadcn/tailwind.css', {
  conditions: new Set(['style']),
})
const license = readFileSync(
  join(dirname(shadcnCss), '..', 'LICENSE.md'),
  'utf8',
)
const styles = join(packageDir, 'dist/styles')

cpSync(join(packageDir, 'src/styles'), styles, { recursive: true })
writeFileSync(
  join(styles, 'shadcn.css'),
  `/*!\n${license.trim()}\n*/\n${readFileSync(shadcnCss, 'utf8')}`,
)

const index = join(styles, 'index.css')
const source = readFileSync(index, 'utf8')
const vendored = source.replace(
  "@import 'shadcn/tailwind.css'",
  "@import './shadcn.css'",
)
if (vendored === source)
  throw new Error('index.css no longer imports shadcn/tailwind.css')
writeFileSync(index, vendored)
