import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const { devDependencies: pinned } = JSON.parse(
  readFileSync(join(packageDir, 'package.json'), 'utf8'),
)
const app = mkdtempSync(join(tmpdir(), 'artifactshare-ui-package-'))
const run = (command, args, cwd = app) =>
  execFileSync(command, args, { cwd, stdio: 'inherit' })
const outside = (name) => `${name}@${pinned[name]}`

try {
  run('pnpm', ['pack', '--pack-destination', app], packageDir)
  const [tarball] = readdirSync(app).filter((name) => name.endsWith('.tgz'))
  const files = {
    'package.json': '{ "private": true, "type": "module" }',
    'index.html': '<script type="module" src="/main.tsx"></script>',
    'main.css':
      "@import 'tailwindcss';\n@import '@artifactshare/ui/styles.css';",
    'main.tsx': `import './main.css'
import { createRoot } from 'react-dom/client'
import { Button } from '@artifactshare/ui/button'
import { Dialog, DialogContent } from '@artifactshare/ui/dialog'
import { MenuRow } from '@artifactshare/ui/menu-row'
import { cn } from '@artifactshare/ui/utils'
createRoot(document.body).render(
  <Dialog>
    <Button className={cn('mt-2')}>Save</Button>
    <MenuRow label="Notes" current />
    <DialogContent closeLabel="Close">Text</DialogContent>
  </Dialog>,
)`,
    'vite.config.js': `import tailwindcss from '@tailwindcss/vite'
export default { plugins: [tailwindcss()] }`,
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        jsx: 'react-jsx',
        target: 'ES2022',
        module: 'ES2022',
        moduleResolution: 'bundler',
        lib: ['ES2023', 'DOM'],
        types: ['vite/client'],
      },
      include: ['main.tsx'],
    }),
  }
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(app, name), content)
  run('npm', [
    'install',
    '--no-audit',
    '--no-fund',
    '--ignore-scripts',
    join(app, tarball),
    ...[
      '@phosphor-icons/react',
      '@tailwindcss/vite',
      '@types/react',
      '@types/react-dom',
      'react',
      'react-dom',
      'sonner',
      'tailwindcss',
      'typescript',
      'vite',
    ].map(outside),
  ])
  run('npx', ['tsc', '--project', '.'])
  run('npx', ['vite', 'build', '--logLevel', 'warn'])

  const assets = join(app, 'dist/assets')
  const css = readdirSync(assets)
    .filter((name) => name.endsWith('.css'))
    .map((name) => readFileSync(join(assets, name), 'utf8'))
    .join('')
  for (const expected of ['.bg-primary', '.bg-popover', '--primary:', 'Geist'])
    assert.ok(css.includes(expected), `the built stylesheet lacks ${expected}`)
  assert.ok(readdirSync(assets).some((name) => name.endsWith('.woff2')))
} finally {
  rmSync(app, { recursive: true, force: true })
}
