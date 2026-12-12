const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u
const SKILL_ENTRYPOINT = 'SKILL.md'
const SCHEMELESS = /^github\.com\//iu

export type GitHubFolder = {
  repository: string
  path: string
  ref: string | null
}

export type GitHubFolderSpec = {
  repository: string
  choices: GitHubFolder[]
  source: string
}

export function parseGitHubFolder(text: string): GitHubFolderSpec | null {
  const trimmed = text.trim()
  const short = /^github:([^@\s]+?)\/?(?:@([^\s]+))?$/u.exec(trimmed)
  if (short) {
    const [owner = '', repo = '', ...path] = short[1]!.split('/')
    const repository = `${owner}/${repo}`
    if (!REPOSITORY.test(repository) || !validPath(path)) return null
    return {
      repository,
      choices: [{ repository, path: path.join('/'), ref: short[2] ?? null }],
      source: trimmed,
    }
  }
  const url = readGitHubUrl(trimmed)
  if (!url) return null
  const { repository, kind, rest } = url
  const home = `https://github.com/${repository}`
  if (kind === undefined)
    return {
      repository,
      choices: [{ repository, path: '', ref: null }],
      source: home,
    }
  const folder = folderSegments(kind, rest)
  if (!folder || folder.length === 0 || !validPath(folder)) return null
  return {
    repository,
    choices: folder.map((_, index) => {
      const split = folder.length - index
      return {
        repository,
        ref: folder.slice(0, split).join('/'),
        path: folder.slice(split).join('/'),
      }
    }),
    source: `${home}/tree/${folder.map(encodeURIComponent).join('/')}`,
  }
}

export function isGitHubFileUrl(text: string): boolean {
  const url = readGitHubUrl(text.trim())
  return (
    url?.kind === 'blob' &&
    url.rest.length > 1 &&
    url.rest.at(-1) !== SKILL_ENTRYPOINT
  )
}

function readGitHubUrl(text: string) {
  let url: URL
  try {
    url = new URL(SCHEMELESS.test(text) ? `https://${text}` : text)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') return null
  const segments = decodedSegments(url.pathname)
  if (!segments) return null
  const [owner = '', rawRepo = '', kind, ...rest] = segments
  const repository = `${owner}/${rawRepo.replace(/\.git$/u, '')}`
  if (!REPOSITORY.test(repository)) return null
  return { repository, kind, rest }
}

function folderSegments(kind: string, rest: string[]): string[] | null {
  if (kind === 'tree') return rest
  if (kind === 'blob' && rest.at(-1) === SKILL_ENTRYPOINT)
    return rest.slice(0, -1)
  return null
}

function decodedSegments(pathname: string): string[] | null {
  try {
    return pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return null
  }
}

function validPath(segments: string[]): boolean {
  return segments.every(
    (segment) => segment !== '' && segment !== '.' && segment !== '..',
  )
}
