const BLOCK = 512

type TarEntry = { path: string; content?: string; type?: '0' | '5' | '2' }

function header(path: string, size: number, type: string): Uint8Array {
  const block = new Uint8Array(BLOCK)
  const encoder = new TextEncoder()
  const put = (text: string, offset: number) =>
    block.set(encoder.encode(text), offset)
  put(path.slice(0, 100), 0)
  put('0000644\0', 100)
  put(`${size.toString(8).padStart(11, '0')}\0`, 124)
  put('        ', 148)
  put(type, 156)
  put('ustar\0', 257)
  put('00', 263)
  return block
}

function padded(bytes: Uint8Array): Uint8Array[] {
  const rest = bytes.length % BLOCK
  return rest === 0 ? [bytes] : [bytes, new Uint8Array(BLOCK - rest)]
}

function pax(records: Record<string, string>): Uint8Array {
  const body = Object.entries(records)
    .map(([key, value]) => {
      const record = ` ${key}=${value}\n`
      let length = record.length + 1
      while (`${length}${record}`.length !== length) length += 1
      return `${length}${record}`
    })
    .join('')
  return new TextEncoder().encode(body)
}

export async function gitHubTarball(
  repository: string,
  commit: string,
  entries: TarEntry[],
): Promise<Uint8Array<ArrayBuffer>> {
  const root = `${repository.split('/')[1]}-${commit}`
  const parts: Uint8Array[] = []
  const comment = pax({ comment: commit })
  parts.push(
    header('pax_global_header', comment.length, 'g'),
    ...padded(comment),
  )
  parts.push(header(`${root}/`, 0, '5'))
  for (const entry of entries) {
    const path = `${root}/${entry.path}`
    const content = new TextEncoder().encode(entry.content ?? '')
    if (path.length > 100) {
      const long = pax({ path })
      parts.push(header('PaxHeader', long.length, 'x'), ...padded(long))
    }
    parts.push(header(path, content.length, entry.type ?? '0'))
    if (content.length > 0) parts.push(...padded(content))
  }
  parts.push(new Uint8Array(BLOCK * 2))
  const tar = new Blob(parts as BlobPart[]).stream()
  return new Uint8Array(
    await new Response(
      tar.pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer(),
  )
}

function pktLine(text: string): string {
  return `${(text.length + 4).toString(16).padStart(4, '0')}${text}`
}

export function gitRefsAdvertisement(
  head: string,
  refs: Record<string, string>,
): string {
  const [first, ...rest] = Object.entries(refs)
  return [
    pktLine('# service=git-upload-pack\n'),
    '0000',
    pktLine(
      `${head} HEAD\0multi_ack symref=HEAD:${first?.[0] ?? 'refs/heads/main'}\n`,
    ),
    ...[first, ...rest]
      .filter((entry) => entry !== undefined)
      .map(([name, sha]) => pktLine(`${sha} ${name}\n`)),
    '0000',
  ].join('')
}

export type FakeGitHubRepository = {
  head: string
  refs: Record<string, string>
  commits: Record<string, TarEntry[]>
  readableWith?: string[]
}

export type FakeGitHubRequest = {
  method: string
  url: string
  authorization: string | null
}

export type FakeInstallation =
  | { token: string; expiresInMs?: number }
  | { status: number }

function tokenOf(authorization: string | null, scheme: 'Basic' | 'Bearer') {
  if (!authorization?.startsWith(`${scheme} `)) return null
  const value = authorization.slice(scheme.length + 1)
  if (scheme === 'Bearer') return value
  const [user, token] = atob(value).split(':')
  return user === 'x-access-token' ? (token ?? null) : null
}

export function fakeGitHub(
  repositories: Record<string, FakeGitHubRepository>,
  installations: Record<number, FakeInstallation> = {},
) {
  const requests: string[] = []
  const calls: FakeGitHubRequest[] = []
  const canRead = (repository: FakeGitHubRepository, token: string | null) =>
    !repository.readableWith ||
    (token !== null && repository.readableWith.includes(token))
  const tarballOf = async (name: string, commit: string) => {
    const entries = repositories[name]?.commits[commit]
    return entries
      ? new Response(await gitHubTarball(name, commit, entries))
      : new Response('Not found', { status: 404 })
  }
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const authorization = new Headers(init?.headers).get('authorization')
    requests.push(url.toString())
    calls.push({
      method: init?.method ?? 'GET',
      url: url.toString(),
      authorization,
    })
    const token = /^\/app\/installations\/(\d+)\/access_tokens$/u.exec(
      url.pathname,
    )
    if (url.hostname === 'api.github.com' && token) {
      const installation = installations[Number(token[1])]
      if (!installation) return new Response('Not found', { status: 404 })
      if ('status' in installation)
        return new Response('Refused', { status: installation.status })
      return Response.json({
        token: installation.token,
        expires_at: new Date(
          Date.now() + (installation.expiresInMs ?? 60_000),
        ).toISOString(),
      })
    }
    const refs = /^\/([^/]+\/[^/]+)\.git\/info\/refs$/u.exec(url.pathname)
    if (url.hostname === 'github.com' && refs) {
      const repository = repositories[refs[1]!]
      if (!repository) return new Response('Not found', { status: 401 })
      if (!canRead(repository, tokenOf(authorization, 'Basic')))
        return new Response('Not found', {
          status: authorization ? 404 : 401,
        })
      return new Response(
        gitRefsAdvertisement(repository.head, repository.refs),
      )
    }
    const api = /^\/repos\/([^/]+\/[^/]+)\/tarball\/([0-9a-f]{40})$/u.exec(
      url.pathname,
    )
    if (url.hostname === 'api.github.com' && api) {
      const repository = repositories[api[1]!]
      if (!repository || !canRead(repository, tokenOf(authorization, 'Bearer')))
        return new Response('Not found', { status: 404 })
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://codeload.github.com/${api[1]}/legacy.tar.gz/${api[2]}?token=signed`,
        },
      })
    }
    const legacy = /^\/([^/]+\/[^/]+)\/legacy\.tar\.gz\/([0-9a-f]{40})$/u.exec(
      url.pathname,
    )
    if (
      url.hostname === 'codeload.github.com' &&
      legacy &&
      url.searchParams.get('token') === 'signed' &&
      authorization === null
    )
      return await tarballOf(legacy[1]!, legacy[2]!)
    const tarball = /^\/([^/]+\/[^/]+)\/tar\.gz\/([0-9a-f]{40})$/u.exec(
      url.pathname,
    )
    if (url.hostname === 'codeload.github.com' && tarball) {
      const repository = repositories[tarball[1]!]
      if (!repository || !canRead(repository, null))
        return new Response('Not found', { status: 404 })
      return await tarballOf(tarball[1]!, tarball[2]!)
    }
    return new Response('Not found', { status: 404 })
  }) as typeof fetch
  return { fetcher, requests, calls }
}
