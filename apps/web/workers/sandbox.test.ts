import { describe, expect, test, vi } from 'vitest'

const envMock = vi.hoisted(() => ({
  APP_ENV: 'development',
  BETTER_AUTH_SECRET: 'test-secret',
}))

vi.mock('cloudflare:workers', () => ({ env: envMock }))

import {
  SANDBOX_PROBE_MARKER,
  SANDBOX_PROBE_PATH,
} from '../app/lib/sandbox-block-report'
import app from './sandbox'

const env = envMock as unknown as Env

function fetchSandbox(url: string, init?: RequestInit): Promise<Response> {
  return Promise.resolve(
    app.fetch(new Request(url, init), env, {} as ExecutionContext),
  )
}

describe('sandbox worker', () => {
  test('hands artifact sandbox subdomains to the sandbox handler', async () => {
    envMock.APP_ENV = 'development'
    const origin = 'https://a-abc123def4--v-7631.usercontent.localhost:5174'

    const probe = await fetchSandbox(`${origin}${SANDBOX_PROBE_PATH}`)
    const entry = await fetchSandbox(`${origin}/`)

    expect(probe.status).toBe(200)
    await expect(probe.text()).resolves.toBe(SANDBOX_PROBE_MARKER)
    expect(probe.headers.get('X-ArtifactShare-Sandbox-Probe')).toBe(
      SANDBOX_PROBE_MARKER,
    )
    expect(entry.status).toBe(401)
    await expect(entry.text()).resolves.toBe('Invalid token')
  })

  test('refuses the bare sandbox host before the sandbox handler', async () => {
    envMock.APP_ENV = 'development'

    const response = await fetchSandbox(
      `https://sandbox.localhost:5174${SANDBOX_PROBE_PATH}`,
    )

    expect(response.status).toBe(404)
    await expect(response.text()).resolves.toBe('Not found')
    expect(response.headers.has('X-ArtifactShare-Sandbox-Probe')).toBe(false)
  })
})

test.each([
  'abc123def4--v-7631.sandbox.artifactshare.com',
  'abc123def4--v-7631.artifactshare.link',
  'artifactshareusercontent.com',
  'abc123def4.artifactshareusercontent.com',
  'a-abc123def4--v-ff.artifactshareusercontent.com',
])('refuses every content surface on %s', async (host) => {
  envMock.APP_ENV = 'production'
  for (const path of ['/', '/style.css', '/download', SANDBOX_PROBE_PATH]) {
    const response = await fetchSandbox(`https://${host}${path}?t=old`, {
      headers: { Cookie: 'as_bnd=old' },
    })
    expect(response.status).toBe(404)
    await expect(response.text()).resolves.toBe('Not found')
    expect(response.headers.has('X-ArtifactShare-Sandbox-Probe')).toBe(false)
  }
})

test.each(['a', 'l'])('dispatches the %s execution kind', async (kind) => {
  envMock.APP_ENV = 'production'

  const response = await fetchSandbox(
    `https://${kind}-abc123def4--v-7631.artifactshareusercontent.com${SANDBOX_PROBE_PATH}`,
  )

  expect(response.status).toBe(200)
  expect(response.headers.get('X-ArtifactShare-Sandbox-Probe')).toBe(
    SANDBOX_PROBE_MARKER,
  )
})
