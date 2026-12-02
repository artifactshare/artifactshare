import type { ShareDialogConfig } from '../share-dialog-config.js'

interface SnapshotResponse {
  snapshot_id?: unknown
  taken_at?: unknown
}

interface ShareResponse {
  auth_required?: boolean
  verification_uri?: string
  verification_uri_complete?: string | null
  interval_seconds?: number
  user_code?: string
  auth_id?: string
  url?: string
  visibility?: string
  warnings?: { message?: string }[] | null
  error?: unknown
  credential_source?: unknown
}

interface ContextResponse {
  authenticated: boolean
  projects: { id: string; name: string }[] | null
  default_visibility: string | null
  private_default?: boolean
}

interface AuthStatusResponse {
  status?: string
  interval_seconds?: number
  error?: unknown
}

const SHARE_ERROR_KEYS: Record<string, string> = {
  token_invalid: 'errorTokenInvalid',
  bot_token_invalid: 'errorTokenInvalid',
  bot_token_not_imported: 'errorBotTokenNotImported',
  self_upload_disabled: 'errorSelfUploadDisabled',
  workspace_access_revoked: 'errorWorkspaceAccessRevoked',
  storage_limit_exceeded: 'errorStorageLimit',
}

const VISIBILITY_KEYS: Record<string, string> = {
  private: 'visibilityPrivate',
  workspace: 'visibilityWorkspace',
  link: 'visibilityLink',
  project: 'visibilityProject',
}

function byId<T extends HTMLElement>(
  id: string,
  type: { new (): T; prototype: T },
): T {
  const element = document.getElementById(id)
  if (!(element instanceof type))
    throw new Error(`Share dialog is missing #${id}`)
  return element
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function stringField(value: unknown, key: string): string | null {
  if (!isRecord(value)) return null
  const field = value[key]
  return typeof field === 'string' ? field : null
}

export function start(CONFIG: ShareDialogConfig) {
  const lang = (navigator.language || 'en').toLowerCase().startsWith('ja')
    ? 'ja'
    : 'en'
  const messages = CONFIG.messages[lang]
  document.documentElement.lang = lang
  function t(key: string) {
    return messages['preview.shareDialog.' + key] || key
  }

  const dialog = byId('dialog', HTMLElement)
  const heading = byId('title', HTMLElement)
  const destLabel = byId('destLabel', HTMLElement)
  const visLabel = byId('visLabel', HTMLElement)
  const visPrivate = byId('visPrivate', HTMLElement)
  const visWorkspace = byId('visWorkspace', HTMLElement)
  const visLink = byId('visLink', HTMLElement)
  const privateDefaultNote = byId('privateDefaultNote', HTMLElement)
  const notCarried = byId('notCarried', HTMLElement)
  const snapshotNote = byId('snapshotNote', HTMLElement)
  const shareError = byId('shareError', HTMLElement)
  const snapshotRetry = byId('snapshotRetry', HTMLButtonElement)
  const cancelBtn = byId('cancelBtn', HTMLButtonElement)
  const shareBtn = byId('shareBtn', HTMLButtonElement)
  const authTitle = byId('authTitle', HTMLElement)
  const authRequired = byId('authRequired', HTMLElement)
  const authLink = byId('authLink', HTMLAnchorElement)
  const userCode = byId('userCode', HTMLElement)
  const authWaiting = byId('authWaiting', HTMLElement)
  const doneTitle = byId('doneTitle', HTMLElement)
  const shareUrl = byId('shareUrl', HTMLInputElement)
  const copyBtn = byId('copyBtn', HTMLButtonElement)
  const continueBtn = byId('continueBtn', HTMLButtonElement)
  const finishBtn = byId('finishBtn', HTMLButtonElement)
  const destination = byId('destination', HTMLSelectElement)
  const visibility = byId('visibility', HTMLSelectElement)
  const shareNotes = byId('shareNotes', HTMLElement)
  const authPart = dialog.querySelector('.auth-part')

  heading.textContent = t('title') + ' - ' + CONFIG.fileName
  destLabel.textContent = t('destination')
  visLabel.textContent = t('visibility')
  visPrivate.textContent = t('visibilityPrivate')
  visWorkspace.textContent = t('visibilityWorkspace')
  visLink.textContent = t('visibilityLink')
  privateDefaultNote.textContent = t('privateDefault')
  notCarried.textContent = t('notCarried')
  snapshotRetry.textContent = t('retrySnapshot')
  snapshotRetry.addEventListener('click', refreshSnapshot)
  cancelBtn.textContent = t('cancel')
  shareBtn.textContent = t('confirm')
  authTitle.textContent = t('title')
  authRequired.textContent = t('authRequired')
  authWaiting.textContent = t('authWaiting')
  doneTitle.textContent = t('done')
  copyBtn.textContent = t('copy')
  continueBtn.textContent = t('continue')
  finishBtn.textContent = t('finish')

  const headers: Record<string, string> = {
    'content-type': 'application/json',
  }
  headers[CONFIG.mutationHeader] = CONFIG.mutationHeaderValue
  function post<T>(
    path: string,
    body?: unknown,
  ): Promise<{ ok: boolean; body: T }> {
    return fetch(path, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body || {}),
    }).then((response) =>
      response.json().then((json: T) => ({ ok: response.ok, body: json })),
    )
  }

  let snapshotId: string | null = null
  let snapshotFailed = false
  let context: ContextResponse = {
    authenticated: false,
    projects: null,
    default_visibility: null,
  }
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let shareInFlight = false

  function reportSnapshotFailure() {
    // Without a snapshot there is nothing to upload, and a Share button that
    // silently does nothing reads as a broken dialog.
    snapshotFailed = true
    // A failed refresh leaves no current snapshot; drop any earlier capture time.
    snapshotNote.textContent = ''
    snapshotRetry.hidden = false
    shareError.textContent = t('snapshotFailed')
    shareError.style.display = 'block'
    shareBtn.disabled = true
  }

  let snapshotPending = false
  let visibilityChosen = false
  // After sign-in the newly loaded destination must be confirmed before sharing.
  let destinationUnconfirmed = false
  function refreshSnapshot() {
    if (snapshotPending || shareInFlight || dialog.className !== 'dialog')
      return
    const retryFocused = document.activeElement === snapshotRetry
    const shareFocused = document.activeElement === shareBtn
    snapshotPending = true
    snapshotRetry.disabled = true
    snapshotFailed = false
    snapshotId = null
    if (
      shareError.textContent === t('snapshotFailed') ||
      shareError.textContent === t('visibilityUnknown')
    ) {
      shareError.style.display = 'none'
    }
    syncVisibility()
    post<SnapshotResponse>('/api/snapshot')
      .then((result) => {
        if (!result.ok || typeof result.body.snapshot_id !== 'string') {
          reportSnapshotFailure()
          return
        }
        snapshotId = result.body.snapshot_id
        if (
          retryFocused &&
          (document.activeElement === document.body ||
            document.activeElement === snapshotRetry)
        )
          destination.focus()
        snapshotRetry.hidden = true
        const takenAt = new Date(String(result.body.taken_at))
        snapshotNote.textContent = t('snapshotNote').replace(
          '{time}',
          takenAt.toLocaleTimeString(),
        )
        if (destinationUnconfirmed) {
          shareError.textContent = t('confirmDestination')
          shareError.style.display = 'block'
        }
      })
      .catch(reportSnapshotFailure)
      .finally(() => {
        snapshotPending = false
        snapshotRetry.disabled = false
        syncVisibility()
        if (
          !snapshotFailed &&
          shareFocused &&
          !shareBtn.disabled &&
          document.activeElement === document.body
        )
          shareBtn.focus()
        // A shell-triggered refresh also disables Share. If it owned focus,
        // move to the available recovery action instead of leaving keyboard
        // navigation anchored to a disabled control. Preserve moves to fields.
        if (
          snapshotFailed &&
          (retryFocused || shareFocused) &&
          (document.activeElement === document.body ||
            document.activeElement === snapshotRetry ||
            document.activeElement === shareBtn)
        )
          snapshotRetry.focus()
      })
  }
  window.addEventListener('message', (event) => {
    if (
      event.source !== window.opener ||
      event.origin !== CONFIG.artifactOrigin
    )
      return
    const data: unknown = event.data
    if (
      !isRecord(data) ||
      Object.keys(data).length !== 2 ||
      data.source !== 'artifactshare-preview' ||
      data.kind !== 'refresh-snapshot'
    )
      return
    refreshSnapshot()
  })
  refreshSnapshot()

  function loadContext(): Promise<void> {
    return fetch('/api/context')
      .then((response) => response.json() as Promise<ContextResponse>)
      .then((body) => {
        context = body
        const previous = destination.value
        destination.innerHTML = ''
        const home = document.createElement('option')
        home.value = ''
        home.textContent = lang === 'ja' ? 'ホーム' : 'Home'
        destination.appendChild(home)
        for (const project of body.projects || []) {
          const option = document.createElement('option')
          option.value = project.id
          option.textContent = project.name
          destination.appendChild(option)
        }
        destination.value = previous
        if (body.default_visibility && !visibilityChosen) {
          visibility.value = body.default_visibility
        }
        syncVisibility()
      })
      .catch(() => {
        // Without context the audience is unknown; refuse rather than posting
        // the first static option as if it were a resolved default.
        context = {
          authenticated: false,
          projects: null,
          default_visibility: null,
        }
        syncVisibility()
      })
  }
  syncVisibility()
  loadContext()

  function syncVisibility() {
    const projectSelected = destination.value !== ''
    visibility.disabled = projectSelected
    // A project destination carries its own audience, so an unresolved home
    // default only blocks home shares.
    const audienceUnknown = !projectSelected && !context.default_visibility
    shareBtn.disabled =
      audienceUnknown ||
      shareInFlight ||
      snapshotFailed ||
      snapshotPending ||
      !snapshotId
    if (snapshotFailed) {
      // Nothing about the destination can make an unreadable file shareable.
      shareError.textContent = t('snapshotFailed')
      shareError.style.display = 'block'
    } else if (audienceUnknown) {
      shareError.textContent = t('visibilityUnknown')
      shareError.style.display = 'block'
    } else if (shareError.textContent === t('visibilityUnknown')) {
      shareError.style.display = 'none'
    }
    if (projectSelected) {
      if (!visibility.querySelector('option[value="project"]')) {
        const fixed = document.createElement('option')
        fixed.value = 'project'
        fixed.textContent = t('visibilityProject')
        visibility.appendChild(fixed)
      }
      visibility.value = 'project'
    } else if (visibility.value === 'project') {
      visibility.value = context.default_visibility || 'private'
    }
    // Explain a private Home default that came from the account, not a choice.
    privateDefaultNote.style.display =
      !projectSelected &&
      context.private_default &&
      visibility.value === 'private'
        ? ''
        : 'none'
  }
  destination.addEventListener('change', () => {
    destinationUnconfirmed = false
    syncVisibility()
  })
  visibility.addEventListener('change', () => {
    visibilityChosen = true
    syncVisibility()
  })

  function share() {
    if (
      !snapshotId ||
      shareInFlight ||
      snapshotPending ||
      dialog.className !== 'dialog'
    )
      return
    destinationUnconfirmed = false
    const restoreFocus = document.activeElement === shareBtn
    function recoverFocus() {
      if (
        restoreFocus &&
        (document.activeElement === document.body ||
          document.activeElement === shareBtn)
      )
        shareBtn.focus()
    }
    shareInFlight = true
    shareBtn.disabled = true
    shareError.style.display = 'none'
    const projectId = destination.value || null
    const payload: {
      snapshot_id: string
      project_id?: string
      visibility?: string
    } = { snapshot_id: snapshotId }
    if (projectId) payload.project_id = projectId
    else payload.visibility = visibility.value
    post<ShareResponse>('/api/share', payload)
      .then((result) => {
        shareInFlight = false
        shareBtn.disabled = false
        if (result.ok && result.body.auth_required) {
          showAuth(result.body)
          return
        }
        if (result.ok && result.body.url) {
          showDone(
            result.body.url,
            result.body.visibility,
            result.body.warnings,
          )
          return
        }
        recoverFocus()
        shareError.textContent = shareErrorText(result.body)
        shareError.style.display = 'block'
      })
      .catch(() => {
        shareInFlight = false
        shareBtn.disabled = false
        recoverFocus()
        shareError.textContent = t('shareFailed')
        shareError.style.display = 'block'
      })
  }
  shareBtn.addEventListener('click', share)

  function visibilityLabel(value: string) {
    const key = VISIBILITY_KEYS[value]
    return key ? t(key) : value
  }
  // The CLI's own error text is English. Known codes get the dialog's own
  // localized wording; anything else stays a localized generic rather than
  // leaking English into a Japanese UI.
  function shareErrorText(body: ShareResponse | null) {
    if (!body) return t('shareFailed')
    const error = body.error
    if (!error) return t('shareFailed')
    // Logging in again cannot help a token this preview was started with;
    // only a restart can replace it.
    const explicitToken =
      body.credential_source === 'env' ||
      body.credential_source === 'token_option'
    const code = stringField(error, 'code')
    if (
      explicitToken &&
      (code === 'token_invalid' || code === 'auth_required')
    ) {
      return t('errorTokenInvalidExplicit')
    }
    const key = code === null ? undefined : SHARE_ERROR_KEYS[code]
    return key ? t(key) : t('shareFailed')
  }

  function showAuth(auth: ShareResponse) {
    dialog.className = 'dialog auth'
    const link = auth.verification_uri_complete || auth.verification_uri || ''
    authLink.href = link
    authLink.textContent = link
    authLink.focus()
    userCode.textContent = auth.user_code ?? ''
    // The authorization server dictates the poll rate; polling faster earns
    // slow_down responses that never converge.
    let intervalMs = Math.max(1, auth.interval_seconds || 5) * 1000
    const poll = () => {
      fetch(
        '/api/auth-status?auth_id=' + encodeURIComponent(auth.auth_id ?? ''),
      )
        .then((response) => response.json() as Promise<AuthStatusResponse>)
        .then((body) => {
          if (body.status === 'authenticated') {
            clearTimeout(pollTimer)
            dialog.className = 'dialog'
            // Projects only become visible once authenticated; sharing straight
            // away would silently pick Home for a first-time user.
            loadContext().then(() => {
              // Recover focus lost with the hidden sign-in step, but keep a
              // control the person chose while projects were loading.
              const active = document.activeElement
              if (
                !active ||
                active === document.body ||
                authPart?.contains(active)
              )
                destination.focus()
              destinationUnconfirmed = true
              shareError.textContent = t('confirmDestination')
              shareError.style.display = 'block'
            })
            return
          }
          if (body.status === 'failed') {
            clearTimeout(pollTimer)
            dialog.className = 'dialog'
            // An account mismatch is not "sign in again": repeating the same
            // approval never resolves it, so show what the server reported.
            destination.focus()
            const detail =
              stringField(body.error, 'message') ??
              stringField(body.error, 'why')
            const hint = stringField(body.error, 'hint')
            shareError.textContent = detail
              ? detail + (hint ? ' ' + hint : '')
              : t('authRequired')
            shareError.style.display = 'block'
            return
          }
          if (body.interval_seconds) {
            intervalMs = Math.max(1, body.interval_seconds) * 1000
          }
          pollTimer = setTimeout(poll, intervalMs)
        })
        .catch(() => {
          pollTimer = setTimeout(poll, intervalMs)
        })
    }
    pollTimer = setTimeout(poll, intervalMs)
  }

  function showDone(
    url: string,
    confirmed: string | undefined,
    warnings: { message?: string }[] | null | undefined,
  ) {
    dialog.className = 'dialog shared'
    shareUrl.value = url
    shareUrl.focus()
    const notes: string[] = []
    const requested = destination.value ? 'project' : visibility.value
    if (confirmed && confirmed !== requested) {
      notes.push(
        t('visibilityAdjusted').replace(
          '{visibility}',
          visibilityLabel(confirmed),
        ),
      )
    }
    for (const warning of warnings || [])
      if (warning && warning.message) notes.push(warning.message)
    shareNotes.textContent = notes.join(' ')
    shareNotes.style.display = notes.length > 0 ? 'block' : 'none'
    snapshotId = null
  }

  copyBtn.addEventListener('click', () => {
    shareUrl.select()
    const copied = () => {
      copyBtn.textContent = t('copied')
    }
    const clipboard: Clipboard | undefined = navigator.clipboard
    if (clipboard !== undefined && typeof clipboard.writeText === 'function') {
      clipboard.writeText(shareUrl.value).then(copied, copied)
    } else {
      document.execCommand('copy')
      copied()
    }
  })

  finishBtn.addEventListener('click', () => {
    if (window.opener) {
      window.opener.postMessage(
        { source: 'artifactshare-preview-share', kind: 'share-finished' },
        CONFIG.artifactOrigin,
      )
    }
    window.close()
  })
  continueBtn.addEventListener('click', () => {
    window.close()
  })
  cancelBtn.addEventListener('click', () => {
    const finish = () => {
      window.close()
    }
    if (snapshotId) {
      post('/api/snapshot/discard', { snapshot_id: snapshotId }).then(
        finish,
        finish,
      )
    } else {
      finish()
    }
  })
}
