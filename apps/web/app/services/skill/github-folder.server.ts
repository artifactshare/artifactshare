import { SKILL_UPLOAD_LIMITS } from '~/lib/product-contracts'
import type { GitHubFolder, GitHubFolderSpec } from '~/lib/github-folder'
import type { SkillSourceName } from '~/lib/skill-source-form'

export { parseGitHubFolder, type GitHubFolder } from '~/lib/github-folder'

const COMMIT = /^[0-9a-f]{40}$/u
const BLOCK = 512
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
const MAX_FOLDER_BYTES = SKILL_UPLOAD_LIMITS.totalBytes
const MAX_FOLDER_FILES = SKILL_UPLOAD_LIMITS.files

export function gitHubFolderLabel(folder: GitHubFolder): string {
  const path = folder.path ? `/${folder.path}` : ''
  return `github:${folder.repository}${path}${folder.ref ? `@${folder.ref}` : ''}`
}

export function skillSourceName(folder: GitHubFolder): SkillSourceName {
  const { ref } = folder
  const commit = ref !== null && COMMIT.test(ref)
  return {
    repository: folder.repository,
    path: folder.path,
    ref: commit ? ref.slice(0, 7) : ref,
    commit,
  }
}

export function sameGitHubFolder(a: GitHubFolder, b: GitHubFolder): boolean {
  return (
    a.repository.toLowerCase() === b.repository.toLowerCase() &&
    a.path === b.path &&
    a.ref === b.ref
  )
}

export function gitHubTreeUrl(folder: GitHubFolder, commit: string): string {
  const path = folder.path
    ? `/${folder.path.split('/').map(encodeURIComponent).join('/')}`
    : ''
  return `https://github.com/${folder.repository}/tree/${commit}${path}`
}

export function gitHubCommitUrl(folder: GitHubFolder, commit: string): string {
  return `https://github.com/${folder.repository}/commit/${commit}`
}

export function gitHubCompareUrl(
  folder: GitHubFolder,
  from: string,
  to: string,
): string {
  return `https://github.com/${folder.repository}/compare/${from}...${to}`
}

export type GitRefs = { head: string | null; refs: ReadonlyMap<string, string> }

export type GitHubRefusal =
  | { kind: 'repository-unavailable' }
  | { kind: 'github-unreachable' }

export type ResolvedFolder =
  | { kind: 'ok'; folder: GitHubFolder; commit: string }
  | GitHubRefusal
  | { kind: 'ref-not-found' }

export async function resolveGitHubFolder(
  spec: GitHubFolderSpec,
  fetcher: typeof fetch = fetch,
): Promise<ResolvedFolder> {
  const refs = await fetchGitRefs(spec.repository, fetcher)
  if (refs.kind !== 'ok') return refs
  for (const choice of spec.choices) {
    const commit = commitOf(refs.refs, choice.ref)
    if (commit) return { kind: 'ok', folder: choice, commit }
  }
  return { kind: 'ref-not-found' }
}

export function commitOf(refs: GitRefs, ref: string | null): string | null {
  if (ref === null) return refs.head
  if (COMMIT.test(ref)) return ref
  return (
    refs.refs.get(`refs/heads/${ref}`) ??
    refs.refs.get(`refs/tags/${ref}^{}`) ??
    refs.refs.get(`refs/tags/${ref}`) ??
    null
  )
}

export async function fetchGitRefs(
  repository: string,
  fetcher: typeof fetch = fetch,
): Promise<{ kind: 'ok'; refs: GitRefs } | GitHubRefusal> {
  const advertisement = await askGitHub(
    `https://github.com/${repository}.git/info/refs?service=git-upload-pack`,
    fetcher,
  )
  if (!(advertisement instanceof ReadableStream)) return advertisement
  return {
    kind: 'ok',
    refs: parseGitRefs(await new Response(advertisement).text()),
  }
}

// GitHub answers 401 or 404 for a repository it does not serve to everyone.
// Any other failure (429, 5xx, a dropped connection) says nothing about the
// repository, so the caller can try again later.
async function askGitHub(
  url: string,
  fetcher: typeof fetch,
): Promise<ReadableStream | GitHubRefusal> {
  const response = await fetcher(url, {
    headers: { 'user-agent': 'artifactshare-skill-source' },
  }).catch((error: unknown) => {
    console.warn('github_request_failed', {
      host: new URL(url).host,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  })
  if (response?.ok && response.body) return response.body
  await response?.body?.cancel()
  const status = response?.status ?? null
  if (status !== null)
    console.warn('github_request_failed', { host: new URL(url).host, status })
  return status === 401 || status === 404
    ? { kind: 'repository-unavailable' }
    : { kind: 'github-unreachable' }
}

function parseGitRefs(advertisement: string): GitRefs {
  const refs = new Map<string, string>()
  let head: string | null = null
  let offset = 0
  while (offset + 4 <= advertisement.length) {
    const length = Number.parseInt(advertisement.slice(offset, offset + 4), 16)
    if (!Number.isFinite(length)) break
    if (length === 0) {
      offset += 4
      continue
    }
    const line = advertisement
      .slice(offset + 4, offset + length)
      .split('\0')[0]!
      .trimEnd()
    offset += length
    const [sha, name] = line.split(' ')
    if (!sha || !name || !COMMIT.test(sha)) continue
    if (name === 'HEAD') head = sha
    else refs.set(name, sha)
  }
  return { head, refs }
}

export type DownloadedFolder =
  | { kind: 'ok'; files: File[] }
  | { kind: 'folder-not-found' }
  | { kind: 'too-large' }
  | GitHubRefusal

export async function downloadGitHubFolder(
  folder: GitHubFolder,
  commit: string,
  fetcher: typeof fetch = fetch,
): Promise<DownloadedFolder> {
  const archive = await askGitHub(
    `https://codeload.github.com/${folder.repository}/tar.gz/${commit}`,
    fetcher,
  )
  if (!(archive instanceof ReadableStream)) return archive
  const prefix = folder.path ? `${folder.path}/` : ''
  const entries = readTar(
    archive.pipeThrough(new DecompressionStream('gzip')),
  )
  const files: File[] = []
  let folderBytes = 0
  try {
    for await (const entry of entries) {
      const inRepository = entry.path.slice(entry.path.indexOf('/') + 1)
      if (entry.type !== 'file' || !inRepository.startsWith(prefix)) {
        await entry.skip()
        continue
      }
      folderBytes += entry.size
      if (folderBytes > MAX_FOLDER_BYTES || files.length >= MAX_FOLDER_FILES) {
        await entries.return(undefined)
        return { kind: 'too-large' }
      }
      files.push(
        new File([await entry.bytes()], inRepository.slice(prefix.length)),
      )
    }
  } catch (error) {
    if (error instanceof ArchiveTooLargeError) return { kind: 'too-large' }
    throw error
  }
  return files.length === 0
    ? { kind: 'folder-not-found' }
    : { kind: 'ok', files }
}

class ArchiveTooLargeError extends Error {}

type TarEntry = {
  path: string
  type: 'file' | 'other'
  size: number
  bytes(): Promise<Uint8Array<ArrayBuffer>>
  skip(): Promise<void>
}

async function* readTar(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<TarEntry, void, undefined> {
  const reader = stream.getReader()
  let buffered = new Uint8Array(0)
  let consumed = 0
  const fill = async (length: number) => {
    while (buffered.length < length) {
      const { done, value } = await reader.read()
      if (done) return false
      consumed += value.length
      if (consumed > MAX_ARCHIVE_BYTES) throw new ArchiveTooLargeError()
      const next = new Uint8Array(buffered.length + value.length)
      next.set(buffered)
      next.set(value, buffered.length)
      buffered = next
    }
    return true
  }
  const take = async (length: number) => {
    const out = new Uint8Array(new ArrayBuffer(length))
    let written = 0
    while (written < length) {
      if (!(await fill(Math.min(BLOCK * 128, length - written))))
        if (buffered.length === 0) throw new Error('The archive ended early.')
      const chunk = buffered.subarray(
        0,
        Math.min(buffered.length, length - written),
      )
      out.set(chunk, written)
      written += chunk.length
      buffered = buffered.subarray(chunk.length)
    }
    return out
  }
  const drop = async (length: number) => {
    let left = length
    while (left > 0) {
      if (buffered.length === 0 && !(await fill(1)))
        throw new Error('The archive ended early.')
      const step = Math.min(buffered.length, left)
      buffered = buffered.subarray(step)
      left -= step
    }
  }
  let longName: string | null = null
  try {
    for (;;) {
      if (!(await fill(BLOCK))) return
      const header = await take(BLOCK)
      if (header.every((byte) => byte === 0)) return
      const size = Number.parseInt(field(header, 124, 12) || '0', 8)
      const padded = Math.ceil(size / BLOCK) * BLOCK
      const flag = String.fromCharCode(header[156]!)
      if (flag === 'x' || flag === 'L') {
        const body = new TextDecoder().decode(
          (await take(padded)).subarray(0, size),
        )
        longName = flag === 'L' ? body.replace(/\0+$/u, '') : paxPath(body)
        continue
      }
      if (flag === 'g') {
        await drop(padded)
        continue
      }
      const prefix = field(header, 345, 155)
      const name = field(header, 0, 100)
      const path = longName ?? (prefix ? `${prefix}/${name}` : name)
      longName = null
      let read = false
      const entry: TarEntry = {
        path,
        type: flag === '0' || flag === '\0' ? 'file' : 'other',
        size,
        bytes: async () => {
          read = true
          const body = await take(padded)
          return body.slice(0, size)
        },
        skip: async () => {
          read = true
          await drop(padded)
        },
      }
      yield entry
      if (!read) await drop(padded)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

function field(header: Uint8Array, offset: number, length: number): string {
  const bytes = header.subarray(offset, offset + length)
  const end = bytes.indexOf(0)
  return new TextDecoder()
    .decode(end === -1 ? bytes : bytes.subarray(0, end))
    .trim()
}

function paxPath(records: string): string | null {
  for (const record of records.split('\n')) {
    const match = /^\d+ path=(.*)$/u.exec(record)
    if (match) return match[1]!
  }
  return null
}
