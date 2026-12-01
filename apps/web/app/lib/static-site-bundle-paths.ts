import { STATIC_SITE_UPLOAD_LIMITS } from '~/lib/product-contracts'

const MAX_STATIC_SITE_PATH_CHARS = STATIC_SITE_UPLOAD_LIMITS.pathChars
const MAX_STATIC_SITE_FOLDER_DEPTH = STATIC_SITE_UPLOAD_LIMITS.folderDepth
const IGNORED_STATIC_SITE_FILE_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
])
const IGNORED_STATIC_SITE_PATH_SEGMENTS = new Set(['__MACOSX'])

export function normalizeBundlePath(path: string): string {
  const slashOnly = path.replaceAll('\\', '/')
  const segments = slashOnly.split('/').filter((s) => s !== '' && s !== '.')
  const onlySegment = segments.length === 1 ? segments[0] : undefined
  if (onlySegment) {
    const lower = onlySegment.toLowerCase()
    if (lower === 'index.html' || lower === 'index.md') {
      segments[0] = lower
    }
  }
  return `/${segments.join('/')}`.normalize('NFC')
}

function bundleFolderDepth(path: string): number {
  return Math.max(path.split('/').filter(Boolean).length - 1, 0)
}

export function validatePreparedStaticSitePath(
  path: string,
  seenPathsLower: ReadonlySet<string>,
):
  | { kind: 'path-too-long'; path: string; limitChars: number }
  | { kind: 'path-too-deep'; path: string; limitDepth: number }
  | { kind: 'duplicate-path'; path: string }
  | null {
  if (path.length > MAX_STATIC_SITE_PATH_CHARS) {
    return {
      kind: 'path-too-long',
      path,
      limitChars: MAX_STATIC_SITE_PATH_CHARS,
    }
  }
  if (bundleFolderDepth(path) > MAX_STATIC_SITE_FOLDER_DEPTH) {
    return {
      kind: 'path-too-deep',
      path,
      limitDepth: MAX_STATIC_SITE_FOLDER_DEPTH,
    }
  }
  if (seenPathsLower.has(path.toLowerCase())) {
    return { kind: 'duplicate-path', path }
  }
  return null
}

export function staticSiteR2Prefix(
  workspaceId: string,
  shareableId: string,
  versionId: string,
): string {
  return `${workspaceId}/${shareableId}/${versionId}/`
}

export function staticSiteMimeType(path: string): string | null {
  const extension = path.toLowerCase().match(/\.[^.\\/]+$/)?.[0]
  if (extension === undefined) return null
  switch (extension) {
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8'
    case '.css':
      return 'text/css; charset=utf-8'
    case '.js':
      return 'text/javascript; charset=utf-8'
    case '.json':
      return 'application/json; charset=utf-8'
    case '.xml':
      return 'application/xml; charset=utf-8'
    case '.webmanifest':
      return 'application/manifest+json; charset=utf-8'
    case '.map':
      return 'application/json; charset=utf-8'
    case '.wasm':
      return 'application/wasm'
    case '.parquet':
    case '.data':
      return 'application/octet-stream'
    case '.rsc':
      return 'text/x-component; charset=utf-8'
    case '.meta':
      return 'text/plain; charset=utf-8'
    case '.md':
    case '.markdown':
      return 'text/markdown; charset=utf-8'
    case '.txt':
      return 'text/plain; charset=utf-8'
    case '.svg':
      return 'image/svg+xml'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.gif':
      return 'image/gif'
    case '.webp':
      return 'image/webp'
    case '.avif':
      return 'image/avif'
    case '.mp4':
      return 'video/mp4'
    case '.ico':
      return 'image/x-icon'
    case '.woff':
      return 'font/woff'
    case '.woff2':
      return 'font/woff2'
    default:
      return null
  }
}

export function isIgnoredStaticSiteUploadPath(path: string): boolean {
  const segments = path.split('/').filter(Boolean)
  const fileName = segments.at(-1) ?? path
  return (
    IGNORED_STATIC_SITE_FILE_NAMES.has(fileName) ||
    segments.some((segment) => IGNORED_STATIC_SITE_PATH_SEGMENTS.has(segment))
  )
}

export function staticSiteEntrypointKind(path: string): 'html' | 'md' | null {
  switch (path.toLowerCase()) {
    case '/index.html':
      return 'html'
    case '/index.md':
      return 'md'
    default:
      return null
  }
}
