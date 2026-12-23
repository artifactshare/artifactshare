import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  readContentDeliveryStage,
  verifyContentCutover,
} from './verify-content-cutover.mjs'

function pnpm(args, env = {}) {
  const result = spawnSync('pnpm', args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  })
  if (result.error || result.status !== 0)
    throw new Error('Content deployment failed')
}

function deploy([target, stage]) {
  if (target === 'sandbox') {
    pnpm(['--filter', '@artifactshare/sandbox', 'deploy:production'])
    return
  }
  pnpm(['build:production'], { ARTIFACTSHARE_DELIVERY_STAGE: stage })
  const override = process.env.ARTIFACTSHARE_OVERRIDE_DASHBOARD === 'true'
  pnpm(['deploy:production:app', ...(override ? ['--force'] : [])])
}

export async function deployContentCutover({
  readStage = readContentDeliveryStage,
  verify = verifyContentCutover,
  run = deploy,
  log = console.info,
} = {}) {
  const stage = await readStage()
  log('Content deployment path', {
    path: stage === 'usercontent' ? 'steady-state' : 'transition',
  })
  if (stage !== 'usercontent') {
    await run(['app', 'refuse'])
    await verify('app-refusal')
  }
  await run(['sandbox'])
  await verify('sandbox-ready')
  await run(['app', 'usercontent'])
  await verify('final')
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await deployContentCutover()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
