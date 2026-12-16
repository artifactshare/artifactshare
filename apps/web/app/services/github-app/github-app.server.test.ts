import { describe, expect, test } from 'vitest'
import { decodeBase64Url } from '~/lib/base64url'
import { hmacSha256 } from '~/lib/hmac'
import {
  createAppJwt,
  GitHubApiError,
  installationAccessToken,
  readGitHubAppConfig,
  verifyWebhookSignature,
  type InstallationTokenCache,
} from './github-app.server'

async function rsaKeyPair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  const der = new Uint8Array(
    await crypto.subtle.exportKey('pkcs8', pair.privateKey),
  )
  const base64 = btoa(String.fromCharCode(...der))
  const lines = base64.match(/.{1,64}/g)!.join('\n')
  return {
    publicKey: pair.publicKey,
    pem: `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`,
  }
}

const keys = await rsaKeyPair()
const config = { appId: '123456', privateKey: keys.pem }
const NOW = Date.parse('2026-12-16T00:00:00.000Z')

function decodeSegment(segment: string) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(segment)))
}

async function verifiesWith(publicKey: CryptoKey, jwt: string) {
  const [header, payload, signature] = jwt.split('.') as [
    string,
    string,
    string,
  ]
  return crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    publicKey,
    new Uint8Array(decodeBase64Url(signature)),
    new TextEncoder().encode(`${header}.${payload}`),
  )
}

describe('readGitHubAppConfig', () => {
  const complete = {
    GITHUB_APP_ID: '1',
    GITHUB_APP_SLUG: 'example-app',
    GITHUB_APP_PRIVATE_KEY: 'pem',
    GITHUB_APP_CLIENT_ID: 'Iv1.client',
    GITHUB_APP_CLIENT_SECRET: 'client-secret',
    GITHUB_APP_WEBHOOK_SECRET: 'webhook-secret',
  }

  test('reads a complete configuration', () => {
    expect(readGitHubAppConfig(complete)).toMatchObject({
      appId: '1',
      slug: 'example-app',
    })
  })

  test('turns the feature off when any value is missing or blank', () => {
    expect(readGitHubAppConfig({})).toBeNull()
    expect(
      readGitHubAppConfig({ ...complete, GITHUB_APP_WEBHOOK_SECRET: ' ' }),
    ).toBeNull()
    expect(
      readGitHubAppConfig({ ...complete, GITHUB_APP_PRIVATE_KEY: undefined }),
    ).toBeNull()
  })
})

describe('createAppJwt', () => {
  test('signs an RS256 JWT that the App public key verifies', async () => {
    const jwt = await createAppJwt(config, NOW)
    const [header, payload] = jwt.split('.') as [string, string]

    expect(decodeSegment(header)).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(decodeSegment(payload)).toEqual({
      iss: '123456',
      iat: NOW / 1000 - 60,
      exp: NOW / 1000 + 540,
    })
    await expect(verifiesWith(keys.publicKey, jwt)).resolves.toBe(true)
  })

  test('another key does not verify it', async () => {
    const other = await rsaKeyPair()
    const jwt = await createAppJwt(config, NOW)
    await expect(verifiesWith(other.publicKey, jwt)).resolves.toBe(false)
  })

  test('accepts a PEM stored with escaped newlines', async () => {
    const jwt = await createAppJwt(
      { ...config, privateKey: keys.pem.replace(/\n/g, '\\n') },
      NOW,
    )
    await expect(verifiesWith(keys.publicKey, jwt)).resolves.toBe(true)
  })

  test('names the conversion when the key is not PKCS#8', async () => {
    await expect(
      createAppJwt(
        {
          ...config,
          privateKey:
            '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----',
        },
        NOW,
      ),
    ).rejects.toThrow('openssl pkcs8 -topk8 -nocrypt')
  })
})

describe('installationAccessToken', () => {
  function tokenServer() {
    const requests: Array<{ url: string; authorization: string | null }> = []
    let issued = 0
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization'),
      })
      issued += 1
      return Response.json(
        {
          token: `ghs_token_${issued}`,
          expires_at: new Date(clock.now + 60 * 60 * 1000).toISOString(),
        },
        { status: 201 },
      )
    }) as typeof fetch
    const clock = { now: NOW }
    return { requests, fetcher, clock }
  }

  test('exchanges an App JWT for an installation token and reuses it', async () => {
    const { requests, fetcher, clock } = tokenServer()
    const cache: InstallationTokenCache = new Map()
    const deps = { config, fetcher, now: () => clock.now, cache }

    const first = await installationAccessToken(42, deps)
    clock.now += 50 * 60 * 1000
    const second = await installationAccessToken(42, deps)

    expect(first.token).toBe('ghs_token_1')
    expect(second).toEqual(first)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.url).toBe(
      'https://api.github.com/app/installations/42/access_tokens',
    )
    const jwt = requests[0]!.authorization!.replace(/^Bearer /, '')
    await expect(verifiesWith(keys.publicKey, jwt)).resolves.toBe(true)
  })

  test('fetches a new token within five minutes of expiry', async () => {
    const { requests, fetcher, clock } = tokenServer()
    const cache: InstallationTokenCache = new Map()
    const deps = { config, fetcher, now: () => clock.now, cache }

    await installationAccessToken(42, deps)
    clock.now += 56 * 60 * 1000
    const refreshed = await installationAccessToken(42, deps)

    expect(refreshed.token).toBe('ghs_token_2')
    expect(requests).toHaveLength(2)
  })

  test('keeps tokens apart per installation', async () => {
    const { requests, fetcher, clock } = tokenServer()
    const deps = { config, fetcher, now: () => clock.now, cache: new Map() }

    const a = await installationAccessToken(1, deps)
    const b = await installationAccessToken(2, deps)

    expect(a.token).not.toBe(b.token)
    expect(requests.map((r) => r.url)).toEqual([
      'https://api.github.com/app/installations/1/access_tokens',
      'https://api.github.com/app/installations/2/access_tokens',
    ])
  })

  test('reports the GitHub status when the installation is gone', async () => {
    const fetcher = (async () =>
      new Response('{}', { status: 404 })) as unknown as typeof fetch
    await expect(
      installationAccessToken(7, { config, fetcher, cache: new Map() }),
    ).rejects.toMatchObject(new GitHubApiError('installation token', 404))
  })
})

describe('verifyWebhookSignature', () => {
  const secret = 'webhook-secret'
  const body = '{"action":"deleted","installation":{"id":42}}'

  async function sign(key: string, payload: string) {
    const digest = new Uint8Array(await hmacSha256(key, payload))
    return `sha256=${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`
  }

  test('accepts the signature GitHub computes over the raw body', async () => {
    await expect(
      verifyWebhookSignature(secret, body, await sign(secret, body)),
    ).resolves.toBe(true)
  })

  test('rejects a signature from another secret, a changed body, or none', async () => {
    await expect(
      verifyWebhookSignature(secret, body, await sign('other', body)),
    ).resolves.toBe(false)
    await expect(
      verifyWebhookSignature(secret, `${body} `, await sign(secret, body)),
    ).resolves.toBe(false)
    await expect(verifyWebhookSignature(secret, body, null)).resolves.toBe(
      false,
    )
    await expect(
      verifyWebhookSignature(
        secret,
        body,
        (await sign(secret, body)).replace('sha256=', 'sha1='),
      ),
    ).resolves.toBe(false)
  })
})
