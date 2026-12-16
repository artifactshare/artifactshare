import { z } from 'zod'
import { decodeBase64Url, encodeBase64Url } from '~/lib/base64url'
import { constantTimeEqual, hmacSha256 } from '~/lib/hmac'

export type GitHubAppConfig = {
  appId: string
  slug: string
  privateKey: string
  clientId: string
  clientSecret: string
  webhookSecret: string
}

export type GitHubAppEnv = {
  GITHUB_APP_ID?: string
  GITHUB_APP_SLUG?: string
  GITHUB_APP_PRIVATE_KEY?: string
  GITHUB_APP_CLIENT_ID?: string
  GITHUB_APP_CLIENT_SECRET?: string
  GITHUB_APP_WEBHOOK_SECRET?: string
}

export function readGitHubAppConfig(
  source: GitHubAppEnv,
): GitHubAppConfig | null {
  const config = {
    appId: source.GITHUB_APP_ID?.trim(),
    slug: source.GITHUB_APP_SLUG?.trim(),
    privateKey: source.GITHUB_APP_PRIVATE_KEY?.trim(),
    clientId: source.GITHUB_APP_CLIENT_ID?.trim(),
    clientSecret: source.GITHUB_APP_CLIENT_SECRET?.trim(),
    webhookSecret: source.GITHUB_APP_WEBHOOK_SECRET?.trim(),
  }
  const values = Object.values(config)
  return values.every(Boolean) ? (config as GitHubAppConfig) : null
}

export class GitHubApiError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number,
  ) {
    super(`GitHub ${operation} failed with HTTP ${status}`)
    this.name = 'GitHubApiError'
  }
}

const GITHUB_API = 'https://api.github.com'
const USER_AGENT = 'artifactshare-github-app'
const ENCODER = new TextEncoder()

function githubHeaders(token: string): HeadersInit {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

function pkcs8Der(pem: string): Uint8Array<ArrayBuffer> {
  if (!pem.includes('-----BEGIN PRIVATE KEY-----'))
    throw new Error(
      'GITHUB_APP_PRIVATE_KEY must be a PKCS#8 PEM; convert the key GitHub gives with openssl pkcs8 -topk8 -nocrypt',
    )
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '')
  return new Uint8Array(decodeBase64Url(body))
}

export async function createAppJwt(
  config: Pick<GitHubAppConfig, 'appId' | 'privateKey'>,
  nowMs: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Der(config.privateKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const now = Math.floor(nowMs / 1000)
  const segment = (value: object) =>
    encodeBase64Url(ENCODER.encode(JSON.stringify(value)))
  const unsigned = `${segment({ alg: 'RS256', typ: 'JWT' })}.${segment({
    iat: now - 60,
    exp: now + 9 * 60,
    iss: config.appId,
  })}`
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    ENCODER.encode(unsigned),
  )
  return `${unsigned}.${encodeBase64Url(signature)}`
}

export type InstallationToken = { token: string; expiresAt: string }

export type InstallationTokenCache = Map<number, InstallationToken>

const REFRESH_BEFORE_EXPIRY_MS = 5 * 60 * 1000
const installationTokens: InstallationTokenCache = new Map()

const installationTokenSchema = z.object({
  token: z.string().min(1),
  expires_at: z.string().min(1),
})

export async function installationAccessToken(
  installationId: number,
  {
    config,
    fetcher = fetch,
    now = Date.now,
    cache = installationTokens,
  }: {
    config: Pick<GitHubAppConfig, 'appId' | 'privateKey'>
    fetcher?: typeof fetch
    now?: () => number
    cache?: InstallationTokenCache
  },
): Promise<InstallationToken> {
  const cached = cache.get(installationId)
  if (cached && Date.parse(cached.expiresAt) - now() > REFRESH_BEFORE_EXPIRY_MS)
    return cached
  const response = await fetcher(
    `${GITHUB_API}/app/installations/${installationId}/access_tokens`,
    {
      method: 'POST',
      headers: githubHeaders(await createAppJwt(config, now())),
    },
  )
  if (!response.ok) {
    cache.delete(installationId)
    await response.body?.cancel()
    throw new GitHubApiError('installation token', response.status)
  }
  const body = installationTokenSchema.parse(await response.json())
  const token = { token: body.token, expiresAt: body.expires_at }
  cache.set(installationId, token)
  return token
}

export function forgetInstallationToken(
  installationId: number,
  cache: InstallationTokenCache = installationTokens,
): void {
  cache.delete(installationId)
}

export async function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  header: string | null,
): Promise<boolean> {
  if (!header?.startsWith('sha256=')) return false
  const digest = new Uint8Array(await hmacSha256(secret, rawBody))
  const expected = `sha256=${Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')}`
  return constantTimeEqual(header.toLowerCase(), expected)
}

const userTokenSchema = z.object({ access_token: z.string().min(1) })

export async function exchangeUserCode(
  config: Pick<GitHubAppConfig, 'clientId' | 'clientSecret'>,
  code: string,
  fetcher: typeof fetch,
): Promise<string> {
  const response = await fetcher(
    'https://github.com/login/oauth/access_token',
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
      }),
    },
  )
  if (!response.ok) {
    await response.body?.cancel()
    throw new GitHubApiError('user code exchange', response.status)
  }
  const parsed = userTokenSchema.safeParse(await response.json())
  if (!parsed.success) throw new GitHubApiError('user code exchange', 400)
  return parsed.data.access_token
}

const accountSchema = z.object({
  login: z.string().min(1).max(100),
  type: z.string(),
})

const installationSchema = z.object({
  id: z.number().int().positive(),
  account: accountSchema.nullable(),
  suspended_at: z.string().nullable().optional(),
})

export type UserInstallation = z.infer<typeof installationSchema>

const userInstallationsSchema = z.object({
  installations: z.array(installationSchema),
})

const PAGE_SIZE = 100
const MAX_PAGES = 10

export async function findUserInstallation(
  userToken: string,
  installationId: number,
  fetcher: typeof fetch,
): Promise<UserInstallation | null> {
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await fetcher(
      `${GITHUB_API}/user/installations?per_page=${PAGE_SIZE}&page=${page}`,
      { headers: githubHeaders(userToken) },
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new GitHubApiError('user installations', response.status)
    }
    const { installations } = userInstallationsSchema.parse(
      await response.json(),
    )
    const match = installations.find(({ id }) => id === installationId)
    if (match) return match
    if (installations.length < PAGE_SIZE) return null
  }
  return null
}

const installationRepositoriesSchema = z.object({
  repositories: z.array(z.object({ full_name: z.string().min(3).max(200) })),
})

export async function listInstallationRepositories(
  token: string,
  fetcher: typeof fetch,
  maxPages: number,
): Promise<string[]> {
  const names: string[] = []
  for (let page = 1; page <= maxPages; page += 1) {
    const response = await fetcher(
      `${GITHUB_API}/installation/repositories?per_page=${PAGE_SIZE}&page=${page}`,
      { headers: githubHeaders(token) },
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new GitHubApiError('installation repositories', response.status)
    }
    const { repositories } = installationRepositoriesSchema.parse(
      await response.json(),
    )
    names.push(...repositories.map((repository) => repository.full_name))
    if (repositories.length < PAGE_SIZE) break
  }
  return names
}
