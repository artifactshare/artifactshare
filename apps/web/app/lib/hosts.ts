export const APEX_HOST = 'artifactshare.com'
export const WWW_HOST = 'www.artifactshare.com'
export const LINK_HOST = 'artifactshare.link'
export const SANDBOX_HOST = 'artifactshareusercontent.com'
export const SANDBOX_DEV_SUFFIX = '.usercontent.localhost'
export const DELIVERY_UNAVAILABLE_PATH =
  '/.well-known/artifactshare-delivery-unavailable'

export function artifactDeliveryEnabled(env: {
  APP_ENV: string
  ARTIFACT_DELIVERY_STAGE?: string
}): boolean {
  return !isProduction(env) || env.ARTIFACT_DELIVERY_STAGE === 'usercontent'
}

// Origins where MCP hosts render app widgets. Verified per host via the host's
// frame-ancestors console error:
// - ChatGPT: widget under `<domain>.web-sandbox.oaiusercontent.com`, top
//   `chatgpt.com`.
// - Cursor / VS Code desktop: the app runs at `vscode-file://vscode-app` (a
//   local app origin, not a web page); widgets inherit it.
// - Claude: widget under `{sha256(mcpServerUrl)[:32]}.claudemcpcontent.com`
//   when `_meta.ui.domain` is set to that host.
export const MCP_EMBED_FRAME_ANCESTORS = [
  'https://*.web-sandbox.oaiusercontent.com',
  'https://chatgpt.com',
  'https://chat.openai.com',
  'https://*.claudemcpcontent.com',
  'vscode-file://vscode-app',
  'vscode-webview:',
]

export function isProduction(env: { APP_ENV: string }): boolean {
  return env.APP_ENV === 'production'
}

export function requestHostname(
  request: Request,
  env: { APP_ENV: string },
): string {
  const urlHostname = new URL(request.url).hostname.toLowerCase()
  if (isProduction(env)) return urlHostname
  if (urlHostname.endsWith('.localhost')) return urlHostname

  const originalHostname = hostHeaderHostname(
    request.headers.get('mf-original-hostname'),
  )
  if (originalHostname?.endsWith('.localhost')) {
    return originalHostname
  }

  const hostHostname = hostHeaderHostname(request.headers.get('host'))
  if (hostHostname?.endsWith('.localhost') || hostHostname === 'localhost') {
    return hostHostname
  }
  return urlHostname
}

export const APP_DEV_PORT = 5173
const BUNDLE_SANDBOX_DEV_PORT = 5174

export type DevTopologyEnv = {
  APP_ENV: string
  DEV_APP_PORT?: string
  DEV_SANDBOX_PORT?: string
}

/**
 * Ports below 1024 are rejected: they need privileges, and a default port
 * such as 443 disappears from `https://localhost:443`, so links would silently
 * point at another stack.
 */
export function parseDevPort(
  name: string,
  value: string | undefined,
): number | undefined {
  if (value === undefined || value === '') return undefined
  const port = Number(value)
  if (!/^\d+$/u.test(value) || port < 1024 || port > 65535)
    throw new Error(
      `${name} must be a TCP port from 1024 to 65535, got ${value}`,
    )
  return port
}

function devPort(
  env: DevTopologyEnv,
  name: 'DEV_APP_PORT' | 'DEV_SANDBOX_PORT',
  fallback: number,
): number {
  if (isProduction(env)) return fallback
  return parseDevPort(name, env[name]) ?? fallback
}

export function devAppPort(env: DevTopologyEnv): number {
  return devPort(env, 'DEV_APP_PORT', APP_DEV_PORT)
}

export function devSandboxPort(env: DevTopologyEnv): number {
  return devPort(env, 'DEV_SANDBOX_PORT', BUNDLE_SANDBOX_DEV_PORT)
}

export function devAppOrigin(env: DevTopologyEnv): string {
  return `https://localhost:${devAppPort(env)}`
}

/**
 * Version ids use nanoid's DNS-unsafe alphabet, so encode their UTF-8 bytes
 * as hex.
 */
export function artifactSandboxUrl(
  env: DevTopologyEnv & { ARTIFACT_DELIVERY_STAGE?: string },
  shareableId: string,
  versionId: string,
  token: string,
  entrypointPath = '/index.html',
  options: { domain: 'sandbox' | 'link' } = { domain: 'sandbox' },
): string {
  const enabled = artifactDeliveryEnabled(env)
  const path = enabled
    ? browserEntrypointPath(entrypointPath)
    : DELIVERY_UNAVAILABLE_PATH
  const query = enabled ? `?__as_token=${encodeURIComponent(token)}` : ''
  const label = sandboxVersionLabel(shareableId, versionId, options.domain)
  return isProduction(env)
    ? `https://${label}.${SANDBOX_HOST}${path}${query}`
    : `https://${label}${SANDBOX_DEV_SUFFIX}:${devSandboxPort(env)}${path}${query}`
}

export function linkViewerOrigin(
  production: boolean,
  shareableId: string,
  appPort: number,
): string {
  assertShareableId(shareableId)
  return production
    ? `https://${shareableId}.${LINK_HOST}`
    : `https://${shareableId}.localhost:${appPort}`
}

export function linkViewerUrl(
  production: boolean,
  shareableId: string,
  appPort: number,
): string {
  return `${linkViewerOrigin(production, shareableId, appPort)}/`
}

export function apexManageUrl(shareableId: string): string {
  return `https://${APEX_HOST}/a/${shareableId}`
}

export function shareableUrl(
  baseUrl: string,
  shareableId: string,
  visibility: string,
  production: boolean,
  appPort: number,
): string {
  if (visibility === 'link') {
    return linkViewerUrl(production, shareableId, appPort)
  }
  return new URL(`/a/${shareableId}`, baseUrl).toString()
}

export function skillPageUrl(baseUrl: string, skillId: string): string {
  return new URL(`/skills/${skillId}`, baseUrl).toString()
}

export function linkShareableIdFromHostname(
  hostname: string,
  env: { APP_ENV: string },
): string | null {
  hostname = hostname.toLowerCase()
  const suffix = isProduction(env) ? `.${LINK_HOST}` : '.localhost'
  if (!hostname.endsWith(suffix)) return null
  const label = hostname.slice(0, -suffix.length)
  return /^[a-z0-9]{10}$/.test(label) ? label : null
}

export function sandboxVersionLabel(
  shareableId: string,
  versionId: string,
  domain: 'sandbox' | 'link' = 'sandbox',
): string {
  const bytes = new TextEncoder().encode(versionId)
  if (new TextDecoder('utf-8', { fatal: true }).decode(bytes) !== versionId)
    throw new Error('Invalid sandbox version identity')
  const encodedVersion = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  const label = `${domain === 'link' ? 'l' : 'a'}-${shareableId}--v-${encodedVersion}`
  if (!/^[al]-[a-z0-9]{10}--v-[a-f0-9]+$/.test(label) || label.length > 63) {
    throw new Error('Invalid sandbox version identity')
  }
  return label
}

export function sandboxVersionIdentityFromHostname(
  hostname: string,
  env: { APP_ENV: string },
): {
  shareableId: string
  versionId: string
  domain: 'sandbox' | 'link'
} | null {
  hostname = hostname.toLowerCase()
  const suffix = isProduction(env) ? `.${SANDBOX_HOST}` : SANDBOX_DEV_SUFFIX
  if (!hostname.endsWith(suffix)) return null
  const label = hostname.slice(0, -suffix.length)
  const match = /^([al])-([a-z0-9]{10})--v-([a-f0-9]+)$/.exec(label)
  if (!match) return null
  const [, domainLabel, shareableId, versionHex] = match
  if (!domainLabel || !shareableId || !versionHex) return null
  if (label.length > 63 || versionHex.length % 2 !== 0) return null
  try {
    const bytes = new Uint8Array(
      versionHex.match(/../g)?.map((byte) => Number.parseInt(byte, 16)) ?? [],
    )
    const versionId = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const domain = domainLabel === 'l' ? 'link' : 'sandbox'
    if (
      !versionId ||
      sandboxVersionLabel(shareableId, versionId, domain) !== label
    )
      return null
    return { shareableId, versionId, domain }
  } catch {
    return null
  }
}

export function sandboxAuthority(
  env: DevTopologyEnv,
  uid: string | null,
  aid: string,
  vid: string,
): { kind: 'authenticated' | 'link'; aud: string } {
  const domain = uid === null ? 'link' : 'sandbox'
  return {
    kind: uid === null ? 'link' : 'authenticated',
    aud: new URL(
      artifactSandboxUrl(env, aid, vid, '', '/index.html', { domain }),
    ).hostname,
  }
}

function assertShareableId(shareableId: string): void {
  if (!/^[a-z0-9]{10}$/.test(shareableId)) {
    throw new Error('Invalid shareable id')
  }
}

function browserEntrypointPath(path: string): string {
  if (path.toLowerCase() === '/index.html') return '/'
  return encodeSandboxPath(path)
}

function encodeSandboxPath(path: string): string {
  const segments = path
    .replaceAll('\\', '/')
    .split('/')
    .filter((segment, index) => index === 0 || segment !== '')
  return segments
    .map((segment, index) => (index === 0 ? '' : encodeURIComponent(segment)))
    .join('/')
}

function hostHeaderHostname(host: string | null): string | null {
  if (!host) return null
  try {
    return new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return null
  }
}
