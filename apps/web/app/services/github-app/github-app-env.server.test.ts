import { beforeEach, describe, expect, test, vi } from 'vitest'

const workerEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>)
vi.mock('cloudflare:workers', () => ({ env: workerEnv }))

import { gitHubAppConfig, gitHubAppForWorkspace } from './github-app-env.server'

const COMPLETE = {
  GITHUB_APP_ID: '1',
  GITHUB_APP_SLUG: 'example-app',
  GITHUB_APP_PRIVATE_KEY: 'pem',
  GITHUB_APP_CLIENT_ID: 'Iv1.client',
  GITHUB_APP_CLIENT_SECRET: 'client-secret',
  GITHUB_APP_WEBHOOK_SECRET: 'webhook-secret',
}

describe('gitHubAppForWorkspace', () => {
  beforeEach(() => {
    for (const key of Object.keys(workerEnv)) delete workerEnv[key]
    Object.assign(workerEnv, { APP_ENV: 'development' })
  })

  test('is available when the App is configured and the flag is on', async () => {
    Object.assign(workerEnv, COMPLETE, { DEV_FLAGS: 'skills,github-app' })
    await expect(gitHubAppForWorkspace('workspace-a')).resolves.toMatchObject({
      slug: 'example-app',
    })
  })

  test('is hidden when the flag is off', async () => {
    Object.assign(workerEnv, COMPLETE, { DEV_FLAGS: 'skills' })
    await expect(gitHubAppForWorkspace('workspace-a')).resolves.toBeNull()
    expect(gitHubAppConfig()).not.toBeNull()
  })

  test('is hidden when any App value is missing, even with the flag on', async () => {
    Object.assign(workerEnv, COMPLETE, {
      DEV_FLAGS: 'github-app',
      GITHUB_APP_CLIENT_SECRET: undefined,
    })
    await expect(gitHubAppForWorkspace('workspace-a')).resolves.toBeNull()
    expect(gitHubAppConfig()).toBeNull()
  })
})
