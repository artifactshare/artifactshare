import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const BUILT = 'ARTIFACTSHARE_PUBLIC_WORKERS_BUILT'

export function buildPublicWorkers() {
  if (process.env[BUILT]) return
  execFileSync('pnpm', ['build:workers'], {
    cwd: fileURLToPath(new URL('../../../..', import.meta.url)),
    stdio: 'inherit',
  })
  process.env[BUILT] = '1'
}
