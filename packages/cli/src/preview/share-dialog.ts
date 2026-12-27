import { createHash, randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname } from 'node:path'
import { mutationOriginAllowed } from './request-origin.js'
import { resolveAccountHomeVisibility } from '../home-visibility.js'
import { apiUrl, baseUrlOf, isLocalHostname, requestConfig } from '../api.js'
import {
  resolveCredential,
  resolveEffectiveDefaultProfile,
} from '../credentials.js'
import { botReauthRequiredError, validationError } from '../errors.js'
import { readGlobalConfig } from '../token-store.js'
import {
  resolveDefaultVisibility,
  resolveProjectConfig,
  resolveSharedProjectConfig,
} from '../destination.js'
import { fetchProjects } from '../command-runners/projects.js'
import {
  exchangeDeviceTokenOnce,
  requestDeviceCode,
  verifyAndStoreProfileToken,
  verifyProfileTokenAccount,
} from '../command-runners/login.js'
import { refreshAuthenticatedCredential } from '../command-runners/auto-login.js'
import { appendImages } from '../files.js'
import { isMarkdownFileName, readMarkdownImages } from '../markdown-images.js'
import { postShareUpload } from '../share-upload.js'
import type {
  ApiErrorOptions,
  CliError,
  CliOptions,
  FetchInit,
} from '../types.js'
import {
  PREVIEW_MUTATION_HEADER,
  PREVIEW_MUTATION_HEADER_VALUE,
} from './contract.js'
import { PREVIEW_MESSAGES } from './messages.generated.js'
import {
  SHARE_DIALOG_CLIENT_GLOBAL,
  SHARE_DIALOG_CLIENT_SCRIPT,
} from './share-dialog-client.generated.js'
import type { ShareDialogConfig } from './share-dialog-config.js'
import { escapeHtml } from './shell.js'

export interface ShareDialogHandlerOptions {
  filePath: string
  fileName: string
  artifactOrigin: string
  readFileBytes: () => Buffer
  cliOptions: CliOptions
}

type Snapshot = {
  id: string
  bytes: Buffer
  hash: string
  takenAt: string
}

type PendingAuth = {
  id: string
  deviceCode: string
  /** Seconds the authorization server asked us to wait between exchanges. */
  intervalSeconds: number
  verificationUri: string
  verificationUriComplete: string | null
  userCode: string
  expiresAt: number
}

const MAX_BODY_BYTES = 1024 * 1024

export function createShareDialogHandler(
  options: ShareDialogHandlerOptions,
): (request: IncomingMessage, response: ServerResponse) => void {
  const snapshots = new Map<string, Snapshot>()
  const pendingAuths = new Map<string, PendingAuth>()
  let memoryToken: string | null = null
  let tokenProvenance: Partial<ApiErrorOptions> | null = null

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    if (!hostAllowed(request)) {
      return sendJson(response, 403, { error: 'forbidden_host' })
    }
    const url = new URL(request.url ?? '/', 'http://localhost')
    const route = `${request.method ?? 'GET'} ${url.pathname}`

    if (route === 'GET /') {
      const html = renderPage(options)
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(html)
      return
    }

    if (route === 'GET /api/context') {
      return await handleContext(options, response)
    }

    if (route === 'GET /api/auth-status') {
      return await handleAuthStatus(url, response)
    }

    if (request.method === 'POST') {
      if (
        !mutationOriginAllowed(
          request.headers.origin,
          request.headers.host,
          request.headers['sec-fetch-site'],
        )
      ) {
        return sendJson(response, 403, { error: 'forbidden_origin' })
      }
      if (!mutationHeadersValid(request)) {
        return sendJson(response, 403, { error: 'forbidden' })
      }
      const body = await readBody(request)
      if (body === null) {
        return sendJson(response, 413, { error: 'body_too_large' })
      }
      let parsed: unknown
      try {
        parsed = body.length === 0 ? {} : JSON.parse(body)
      } catch {
        return sendJson(response, 400, { error: 'invalid_json' })
      }
      const payload = isRecord(parsed) ? parsed : {}

      if (url.pathname === '/api/snapshot') {
        const snapshot = takeSnapshot()
        return sendJson(response, 200, {
          snapshot_id: snapshot.id,
          hash: snapshot.hash,
          taken_at: snapshot.takenAt,
        })
      }
      if (url.pathname === '/api/snapshot/discard') {
        const id =
          typeof payload.snapshot_id === 'string' ? payload.snapshot_id : ''
        snapshots.delete(id)
        return sendJson(response, 200, { ok: true })
      }
      if (url.pathname === '/api/share') {
        return await handleShare(payload, response)
      }
    }

    sendJson(response, 404, { error: 'not_found' })
  }

  function takeSnapshot(): Snapshot {
    // Only the newest snapshot can be shared, and closing the popup through
    // window chrome never sends a discard, so older buffers would otherwise
    // pile up for the life of the process.
    snapshots.clear()
    const bytes = options.readFileBytes()
    const snapshot: Snapshot = {
      id: randomUUID(),
      bytes,
      hash: createHash('sha256').update(bytes).digest('hex'),
      takenAt: new Date().toISOString(),
    }
    snapshots.set(snapshot.id, snapshot)
    return snapshot
  }

  async function handleContext(
    handlerOptions: ShareDialogHandlerOptions,
    response: ServerResponse,
  ): Promise<void> {
    const cliOptions = handlerOptions.cliOptions
    const resolved = await resolveDefaultVisibility(
      'home_audience',
      await resolveSharedProjectConfig(),
    ).catch(() => null)
    let defaultVisibility =
      resolved && !('error' in resolved) ? resolved.value : null

    const token = await currentToken(cliOptions)
    const request = requestConfig(cliOptions)
    if (!token.ok || request.error) {
      return sendJson(response, 200, {
        authenticated: false,
        projects: null,
        default_visibility: request.error ? null : defaultVisibility,
        file_name: handlerOptions.fileName,
      })
    }
    let contextToken = token.token
    let privateDefault = false
    let projectsResult = await fetchProjects(
      token.token,
      cliOptions,
      request.init,
    )
    if (projectsResult.error?.code === 'auth_required') {
      const refreshed = await refreshTokenOnce(cliOptions, projectsResult.error)
      if (refreshed !== null) {
        contextToken = refreshed
        projectsResult = await fetchProjects(
          refreshed,
          cliOptions,
          request.init,
        )
      }
    }
    if (resolved && !('error' in resolved)) {
      const audience = await resolveAccountHomeVisibility(
        resolved,
        contextToken,
        cliOptions,
        request.init,
        uploadErrorOptions(baseUrlOf(cliOptions)),
      )
      defaultVisibility = 'error' in audience ? resolved.value : audience.value
      privateDefault = !('error' in audience) && audience.privateDefault
    }
    const projects = projectsResult.error
      ? null
      : projectsResult.projects.map((project) => ({
          id: project.id,
          name: project.name ?? project.id,
        }))
    sendJson(response, 200, {
      authenticated: true,
      projects,
      default_visibility: defaultVisibility,
      private_default: privateDefault,
      file_name: handlerOptions.fileName,
    })
  }

  async function currentToken(
    cliOptions: CliOptions,
  ): Promise<
    { ok: true; token: string } | { ok: false; error: CliError | null }
  > {
    if (memoryToken) return { ok: true, token: memoryToken }
    const credential = await resolveCredential(
      cliOptions,
      await resolveProjectConfig().catch(() => null),
    ).catch(() => null)
    if (credential === null) {
      tokenProvenance = null
      return { ok: false, error: null }
    }
    if (!credential.ok) {
      tokenProvenance = null
      return {
        ok: false,
        error:
          credential.error.code === 'auth_required' ? null : credential.error,
      }
    }
    tokenProvenance = {
      credentialSource: credential.source,
      profile: credential.profile,
      profileCredentialKind: credential.profileCredentialKind,
      botProfile: credential.botProfile,
    }
    return { ok: true, token: credential.token }
  }

  async function effectiveProfileName(cliOptions: CliOptions): Promise<string> {
    const explicit =
      typeof cliOptions.profile === 'string' && cliOptions.profile !== ''
        ? cliOptions.profile
        : null
    if (explicit) return explicit
    const resolved = await resolveEffectiveDefaultProfile(
      await resolveProjectConfig().catch(() => null),
    ).catch(() => ({ profile: null }))
    return resolved.profile ?? 'default'
  }

  async function botProfileBlocked(
    cliOptions: CliOptions,
  ): Promise<CliError | null> {
    if (tokenProvenance?.botProfile === true) {
      const known = tokenProvenance.profile
      return botReauthRequiredError(typeof known === 'string' ? known : '')
    }
    if (typeof cliOptions.token === 'string' && cliOptions.token !== '') {
      return null
    }
    const explicit =
      typeof cliOptions.profile === 'string' && cliOptions.profile !== ''
        ? cliOptions.profile
        : null
    const effective = explicit
      ? { profile: explicit }
      : await resolveEffectiveDefaultProfile(
          await resolveProjectConfig().catch(() => null),
        ).catch(() => ({ profile: null }))
    const profile = effective.profile
    if (!profile) return null
    const config = await readGlobalConfig().catch(() => null)
    if (config?.profiles?.[profile]?.kind !== 'bot') return null
    return botReauthRequiredError(profile)
  }

  function uploadErrorOptions(baseUrl: string): ApiErrorOptions {
    return { authenticated: true, baseUrl, ...tokenProvenance }
  }

  async function refreshTokenOnce(
    cliOptions: CliOptions,
    error: CliError,
  ): Promise<string | null> {
    const credential = await resolveCredential(
      cliOptions,
      await resolveProjectConfig().catch(() => null),
    ).catch(() => null)
    if (!credential?.ok) {
      memoryToken = null
      return null
    }
    if (credential.profileCredentialKind !== 'session') {
      memoryToken = null
      return null
    }
    const refreshed = await refreshAuthenticatedCredential(
      error,
      credential,
      cliOptions,
    ).catch(() => null)
    if (refreshed?.ok) {
      memoryToken = refreshed.credential.token
      tokenProvenance = {
        credentialSource: refreshed.credential.source,
        profile: refreshed.credential.profile,
        profileCredentialKind: refreshed.credential.profileCredentialKind,
        botProfile: refreshed.credential.botProfile,
      }
      return refreshed.credential.token
    }
    memoryToken = null
    return null
  }

  async function handleShare(
    payload: Record<string, unknown>,
    response: ServerResponse,
  ): Promise<void> {
    const snapshotId =
      typeof payload.snapshot_id === 'string' ? payload.snapshot_id : ''
    const snapshot = snapshots.get(snapshotId)
    if (!snapshot) {
      return sendJson(response, 404, { error: 'unknown_snapshot' })
    }
    const cliOptions = options.cliOptions
    const token = await currentToken(cliOptions)
    const request = requestConfig(cliOptions)
    if (request.error) {
      return sendCliError(response, request.error)
    }
    if (!token.ok) {
      if (token.error) return sendCliError(response, token.error)
      const blocked = await botProfileBlocked(cliOptions)
      if (blocked) return sendCliError(response, blocked)
      return await startDeviceAuth(cliOptions, request.init, response)
    }

    const projectId =
      typeof payload.project_id === 'string' && payload.project_id !== ''
        ? payload.project_id
        : null
    let visibility =
      typeof payload.visibility === 'string' && payload.visibility !== ''
        ? payload.visibility
        : null
    if (projectId) {
      visibility = 'project'
    } else if (!visibility) {
      const resolved = await resolveDefaultVisibility(
        'home_audience',
        await resolveSharedProjectConfig(),
      ).catch(() => ({ error: visibilityUnresolvedError() }))
      if ('error' in resolved) {
        return sendCliError(response, resolved.error)
      }
      const audience = await resolveAccountHomeVisibility(
        resolved,
        token.token,
        cliOptions,
        request.init,
        uploadErrorOptions(baseUrlOf(cliOptions)),
      )
      visibility = 'error' in audience ? resolved.value : audience.value
    }

    const { FormData } = await import('undici')
    const { Blob } = await import('node:buffer')
    const form = new FormData()
    form.set('visibility', visibility)
    if (projectId) form.set('container_id', projectId)
    form.append(
      'file',
      new Blob([new Uint8Array(snapshot.bytes)], {
        type: contentTypeForName(options.fileName),
      }),
      options.fileName,
    )

    if (isMarkdownFileName(options.fileName))
      appendImages(
        form,
        await readMarkdownImages(
          options.filePath,
          options.fileName,
          new Blob([new Uint8Array(snapshot.bytes)]),
        ),
      )

    const baseUrl = baseUrlOf(cliOptions)
    const uploadUrl = apiUrl('/api/shareables/uploads', baseUrl)
    const result = await postShareUpload(
      {
        uploadUrl,
        token: token.token,
        form,
        requestInit: request.init,
        errorOptions: uploadErrorOptions(baseUrl),
      },
      baseUrl,
      artifactKindForName(options.fileName),
    )
    if ('error' in result && result.error.code === 'auth_required') {
      const refreshed = await refreshTokenOnce(cliOptions, result.error)
      if (!refreshed) {
        const blocked = await botProfileBlocked(cliOptions)
        if (blocked) return sendCliError(response, blocked)
        return await startDeviceAuth(cliOptions, request.init, response)
      }
      const retry = await postShareUpload(
        {
          uploadUrl,
          token: refreshed,
          form,
          requestInit: request.init,
          errorOptions: uploadErrorOptions(baseUrl),
        },
        baseUrl,
        artifactKindForName(options.fileName),
      )
      if ('error' in retry) {
        return sendCliError(
          response,
          retry.error,
          tokenProvenance?.credentialSource ?? null,
        )
      }
      snapshots.delete(snapshotId)
      return sendJson(response, 200, {
        url: retry.body.url,
        id: retry.body.id,
        version_id: retry.body.versionId,
        visibility: retry.body.visibility ?? visibility,
        warnings: retry.body.warnings,
      })
    }
    if ('error' in result) {
      return sendCliError(
        response,
        result.error,
        tokenProvenance?.credentialSource ?? null,
      )
    }
    snapshots.delete(snapshotId)
    sendJson(response, 200, {
      url: result.body.url,
      id: result.body.id,
      version_id: result.body.versionId,
      visibility: result.body.visibility ?? visibility,
      warnings: result.body.warnings,
    })
  }

  async function startDeviceAuth(
    cliOptions: CliOptions,
    init: FetchInit,
    response: ServerResponse,
  ): Promise<void> {
    const code = await requestDeviceCode(cliOptions, init)
    if ('error' in code) {
      return sendCliError(response, code.error)
    }
    const pending: PendingAuth = {
      id: randomUUID(),
      deviceCode: code.device_code,
      intervalSeconds: Math.max(1, code.interval || 5),
      verificationUri: code.verification_uri,
      verificationUriComplete: code.verification_uri_complete ?? null,
      userCode: code.user_code,
      expiresAt: Date.now() + code.expires_in * 1000,
    }
    pendingAuths.set(pending.id, pending)
    sendJson(response, 200, {
      auth_required: true,
      verification_uri: pending.verificationUri,
      verification_uri_complete: pending.verificationUriComplete,
      interval_seconds: pending.intervalSeconds,
      user_code: pending.userCode,
      auth_id: pending.id,
    })
  }

  async function handleAuthStatus(
    url: URL,
    response: ServerResponse,
  ): Promise<void> {
    const authId = url.searchParams.get('auth_id') ?? ''
    const pending = pendingAuths.get(authId)
    if (!pending) {
      return sendJson(response, 404, { status: 'failed' })
    }
    if (Date.now() > pending.expiresAt) {
      pendingAuths.delete(authId)
      return sendJson(response, 200, { status: 'failed' })
    }
    const cliOptions = options.cliOptions
    const request = requestConfig(cliOptions)
    if (request.error) {
      pendingAuths.delete(authId)
      return sendJson(response, 200, { status: 'failed' })
    }
    const exchange = await exchangeDeviceTokenOnce(
      cliOptions,
      pending.deviceCode,
      request.init,
    )
    if ('error' in exchange) {
      // A network blip is not a verdict on the approval the user may have just
      // granted, so the pending authorization survives it and the next poll
      // asks again. `login` tolerates the same failures for the same reason.
      if (exchange.error.code === 'network_failed') {
        return sendJson(response, 200, { status: 'pending' })
      }
      pendingAuths.delete(authId)
      return sendJson(response, 200, { status: 'failed' })
    }
    if (exchange.status === 'success') {
      pendingAuths.delete(authId)
      const profile = await effectiveProfileName(cliOptions)
      const sessionExpiresAt =
        exchange.token.expires_in === undefined
          ? null
          : new Date(
              Date.now() + exchange.token.expires_in * 1000,
            ).toISOString()
      const verified = await verifyProfileTokenAccount(
        profile,
        exchange.token.access_token,
        cliOptions,
        request.init,
      ).catch(() => null)
      if (!verified?.ok) {
        pendingAuths.delete(authId)
        return sendJson(response, 200, {
          status: 'failed',
          ...(verified ? { error: verified.error } : {}),
        })
      }
      await verifyAndStoreProfileToken(
        profile,
        exchange.token.access_token,
        cliOptions,
        request.init,
        sessionExpiresAt,
      ).catch(() => null)
      memoryToken = exchange.token.access_token
      tokenProvenance = {
        credentialSource: 'profile',
        profile,
        profileCredentialKind: 'session',
        botProfile: false,
      }
      return sendJson(response, 200, { status: 'authenticated' })
    }
    if (
      exchange.status === 'pending' ||
      exchange.status === 'slow_down' ||
      exchange.status === 'retry_later'
    ) {
      if (exchange.status === 'slow_down') {
        pending.intervalSeconds += 5
      }
      return sendJson(response, 200, {
        status: 'pending',
        interval_seconds: pending.intervalSeconds,
      })
    }
    pendingAuths.delete(authId)
    sendJson(response, 200, { status: 'failed' })
  }

  return (request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) {
        sendJson(response, 500, { error: 'internal_error' })
      } else {
        response.end()
      }
    })
  }
}

function hostAllowed(request: IncomingMessage): boolean {
  const host = request.headers.host
  if (!host) return false
  try {
    return isLocalHostname(new URL(`http://${host}`).hostname)
  } catch {
    return false
  }
}

function mutationHeadersValid(request: IncomingMessage): boolean {
  const contentType = String(request.headers['content-type'] ?? '')
  if (!contentType.toLowerCase().startsWith('application/json')) return false
  return (
    request.headers[PREVIEW_MUTATION_HEADER] === PREVIEW_MUTATION_HEADER_VALUE
  )
}

function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        request.removeAllListeners('data')
        resolve(null)
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      // Decoding per chunk would corrupt a multi-byte character split across a
      // chunk boundary.
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    request.on('error', reject)
  })
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  if (response.headersSent) return
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

function sendCliError(
  response: ServerResponse,
  error: CliError,
  credentialSource: string | null = null,
): void {
  sendJson(response, 502, { error, credential_source: credentialSource })
}

function visibilityUnresolvedError(): CliError {
  return validationError(
    'The default audience could not be resolved.',
    'Fix the Artifact Share config, or pick an audience explicitly before sharing.',
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function artifactKindForName(fileName: string): string {
  const extension = extname(fileName).toLowerCase()
  return extension === '.md' || extension === '.markdown'
    ? 'markdown_page'
    : 'html_page'
}

function contentTypeForName(fileName: string): string {
  return artifactKindForName(fileName) === 'markdown_page'
    ? 'text/markdown'
    : 'text/html'
}

function embedJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('</', '<\\/')
    .replaceAll('<!--', '<\\!--')
}

function renderPage(options: ShareDialogHandlerOptions): string {
  const config: ShareDialogConfig = {
    messages: {
      en: pickShareMessages('en'),
      ja: pickShareMessages('ja'),
    },
    artifactOrigin: options.artifactOrigin,
    fileName: options.fileName,
    mutationHeader: PREVIEW_MUTATION_HEADER,
    mutationHeaderValue: PREVIEW_MUTATION_HEADER_VALUE,
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.fileName)}</title>
<style>
  :root {
    --background: #ffffff; --surface-warm: #fbfaf8; --foreground: #37352f;
    --muted-foreground: rgba(55,53,47,0.86); --faint: rgba(55,53,47,0.45);
    --border: rgba(55,53,47,0.1); --border-strong: rgba(55,53,47,0.22);
    --accent: rgba(55,53,47,0.04); --link: #116bb1; --primary: #1766ad;
    --badge-on-link: #ffffff; --card: #ffffff; --r-md: 6px; --r-lg: 8px;
    --shadow-lg: rgba(15,15,15,0.05) 0 0 0 1px, rgba(15,15,15,0.1) 0 8px 24px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --background: #111315; --surface-warm: #0e1012; --foreground: #e7e2d8;
      --muted-foreground: rgba(231,226,216,0.77); --faint: rgba(231,226,216,0.4);
      --border: rgba(231,226,216,0.13); --border-strong: rgba(231,226,216,0.28);
      --accent: rgba(231,226,216,0.07); --link: #7db7ff; --primary: #7db7ff;
      --badge-on-link: #111315; --card: #191c1f;
      --shadow-lg: rgba(0,0,0,0.4) 0 0 0 1px, rgba(0,0,0,0.5) 0 8px 24px;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--surface-warm); color: var(--foreground);
    font-family: ui-sans-serif, -apple-system, "Segoe UI", "Hiragino Sans", sans-serif;
    font-size: 14px; line-height: 1.5; min-height: 100vh;
    display: grid; place-items: center; padding: 16px; }
  .dialog { width: min(400px, calc(100vw - 32px)); background: var(--card);
    border-radius: var(--r-lg); box-shadow: var(--shadow-lg); padding: 20px; }
  .dialog h3 { margin: 0 0 12px; font-size: 15px; }
  .field { margin-bottom: 12px; font-size: 13px; }
  .field label { display: block; font-size: 11px; color: var(--muted-foreground); margin-bottom: 4px; }
  select { width: 100%; font: inherit; font-size: 13px; padding: 6px 8px;
    border: 1px solid var(--border-strong); border-radius: var(--r-md);
    background: var(--background); color: var(--foreground); }
  .note { font-size: 12px; color: var(--muted-foreground);
    background: var(--accent); border-radius: var(--r-md);
    padding: 8px 10px; margin-bottom: 12px; }
  .note:empty { display: none; }
  /* Keep keyboard focus visible on the blue primary action and in WebKit. */
  .btn:focus-visible, select:focus-visible, input:focus-visible, a:focus-visible {
    outline: 2px solid var(--link); outline-offset: 2px; }
  .row { display: flex; justify-content: flex-end; gap: 8px; }
  .btn { font: inherit; font-size: 13px; cursor: pointer; border: 1px solid var(--border);
    border-radius: var(--r-md); background: var(--background); color: var(--foreground);
    padding: 5px 12px; }
  .btn:hover { background: var(--accent); }
  .btn-primary { background: var(--primary); border-color: var(--primary); color: var(--badge-on-link); }
  .btn-primary:not(:disabled):hover, .btn-primary:not(:disabled):focus { background: var(--primary); }
  .btn-primary:disabled:hover { background: var(--primary); }
  .btn[disabled] { opacity: 0.5; cursor: default; }
  .url-box { display: flex; gap: 8px; margin-bottom: 12px; }
  .url-box input { min-width: 0; flex: 1; font: inherit; font-size: 13px; padding: 6px 8px;
    border: 1px solid var(--border-strong); border-radius: var(--r-md);
    background: var(--background); color: var(--foreground); }
  .auth-part, .done-part { display: none; }
  .dialog.auth .form-part { display: none; }
  .dialog.auth .auth-part { display: block; }
  .dialog.shared .form-part, .dialog.shared .auth-part { display: none; }
  .dialog.shared .done-part { display: block; }
  a { color: var(--link); }
  .user-code { font-size: 18px; font-weight: 700; letter-spacing: 2px; margin: 8px 0; }
  .error { color: var(--foreground); font-size: 12px; margin-bottom: 8px; display: none; }
</style>
</head>
<body>
<div class="dialog" id="dialog">
  <div class="form-part">
    <h3 id="title"></h3>
    <div class="field">
      <label id="destLabel" for="destination"></label>
      <select id="destination"></select>
    </div>
    <div class="field">
      <label id="visLabel" for="visibility"></label>
      <select id="visibility">
        <option value="private" id="visPrivate"></option>
        <option value="workspace" id="visWorkspace"></option>
        <option value="link" id="visLink"></option>
      </select>
    </div>
    <div class="note" id="privateDefaultNote"></div>
    <div class="note" id="notCarried"></div>
    <div class="note" id="snapshotNote"></div>
    <div class="error" id="shareError" role="alert"></div>
    <div class="row">
      <button class="btn" id="snapshotRetry" hidden></button>
      <button class="btn" id="cancelBtn"></button>
      <button class="btn btn-primary" id="shareBtn"></button>
    </div>
  </div>
  <div class="auth-part">
    <h3 id="authTitle"></h3>
    <div class="note" id="authRequired"></div>
    <div><a id="authLink" target="_blank" rel="noopener"></a></div>
    <div class="user-code" id="userCode"></div>
    <div id="authWaiting"></div>
  </div>
  <div class="done-part">
    <h3 id="doneTitle"></h3>
    <div class="url-box">
      <input readonly id="shareUrl" aria-labelledby="doneTitle">
      <button class="btn" id="copyBtn"></button>
    </div>
    <p class="note" id="shareNotes" style="display:none"></p>
    <div class="row">
      <button class="btn" id="continueBtn"></button>
      <button class="btn btn-primary" id="finishBtn"></button>
    </div>
  </div>
</div>
<script>
${SHARE_DIALOG_CLIENT_SCRIPT}
${SHARE_DIALOG_CLIENT_GLOBAL}.start(${embedJson(config)});
</script>
</body>
</html>
`
}

function pickShareMessages(locale: 'en' | 'ja'): Record<string, string> {
  const all = PREVIEW_MESSAGES[locale] as Record<string, string>
  const picked: Record<string, string> = {}
  for (const key of Object.keys(all)) {
    const value = all[key]
    if (key.startsWith('preview.shareDialog.') && value !== undefined) {
      picked[key] = value
    }
  }
  return picked
}
