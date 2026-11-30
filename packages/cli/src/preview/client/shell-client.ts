import {
  parsePreviewObservation,
  type AnchorVerdict,
  type Rect,
} from '@artifactshare/viewer-kit/reporter-protocol'
import {
  rewritableText,
  type PreviewAgentNotificationProjection,
  type PreviewAnchor,
  type PreviewAnnotation,
  type PreviewAnnotationStatus,
  type PreviewRewrite,
  type PreviewThreadMessage,
} from '../contract.js'
import type { PreviewShellConfig } from '../shell-config.js'

const MUTATION_HEADER = 'x-artifactshare-preview'

type MessageKey = keyof PreviewShellConfig['messages']['en']
type AgentView = Pick<PreviewAgentNotificationProjection, 'state'> &
  Partial<Pick<PreviewAgentNotificationProjection, 'provider'>>
type LocatedAnchor = Exclude<PreviewAnchor, { kind: 'artifact' }>
interface AnnotationsSnapshot {
  annotations?: PreviewAnnotation[]
  agent?: AgentView
  revision?: string | null
  quarantined?: boolean
}
interface SaveAttempt {
  anchor: LocatedAnchor
  comment: string
  rewrite: PreviewRewrite | null
  key: string
  threads: Set<string>
}
interface ThreadView {
  root: HTMLDivElement
  head: HTMLDivElement
  num: HTMLSpanElement
  label: HTMLSpanElement
  state: HTMLSpanElement
  action: string
  button: HTMLButtonElement | null
  screenLink: HTMLButtonElement | null
  rewrite: {
    root: HTMLDivElement
    before: HTMLElement
    after: HTMLElement
  } | null
  messages: Map<
    string,
    { root: HTMLDivElement; who: HTMLSpanElement; body: Text }
  >
}
interface PendingRestore {
  thread: string
  target: string
  timer: ReturnType<typeof setTimeout> | undefined
}

function byId<T extends HTMLElement>(
  id: string,
  type: { new (): T; prototype: T },
): T {
  const element = document.getElementById(id)
  if (!(element instanceof type))
    throw new Error(`Preview shell is missing #${id}`)
  return element
}

function inside<T extends Element>(
  root: ParentNode,
  selector: string,
  type: { new (): T; prototype: T },
): T {
  const element = root.querySelector(selector)
  if (!(element instanceof type))
    throw new Error(`Preview shell is missing ${selector}`)
  return element
}

export function start(CONFIG: PreviewShellConfig) {
  const locale = (navigator.language || 'en').toLowerCase().startsWith('ja')
    ? 'ja'
    : 'en'
  const dict: Record<string, string> = CONFIG.messages[locale]
  const fallback: Record<string, string> = CONFIG.messages.en
  // The document is authored as Japanese; an English UI must say so, or a
  // screen reader pronounces it with Japanese rules.
  document.documentElement.lang = locale
  function t(key: string, params?: Record<string, string | number>) {
    let text = dict[key] || fallback[key] || key
    if (params) {
      for (const name of Object.keys(params)) {
        text = text.split('{' + name + '}').join(String(params[name]))
      }
    }
    return text
  }
  function tCount(base: string, n: number) {
    return t(n === 1 ? base + 'One' : base + 'Other', { n })
  }
  document.querySelectorAll('[data-msg]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-msg') ?? '')
  })
  const watchStatus = byId('watchStatus', HTMLElement)
  watchStatus.setAttribute(
    'aria-label',
    t('preview.localBadge') + ' · ' + t('preview.watching'),
  )
  watchStatus.title = t('preview.watching')

  const frame = byId('artifactFrame', HTMLIFrameElement)
  const canvasBackground = document.getElementById('canvasBackground')
  if (canvasBackground instanceof HTMLSelectElement)
    canvasBackground.addEventListener('change', () => {
      frame.style.backgroundColor =
        canvasBackground.value === 'dark' ? '#111315' : '#ffffff'
    })

  const body = document.body
  const popover = byId('popover', HTMLElement)
  const popTarget = byId('popTarget', HTMLElement)
  const popText = byId('popText', HTMLTextAreaElement)
  const popRewrite = byId('popRewrite', HTMLTextAreaElement)
  const popAdd = byId('popAdd', HTMLButtonElement)
  const popCancel = byId('popCancel', HTMLButtonElement)
  const popStatus = byId('popStatus', HTMLElement)
  const popError = byId('popError', HTMLElement)
  const orphanNotice = byId('orphanNotice', HTMLElement)
  const orphanText = byId('orphanText', HTMLElement)
  const orphanDiscard = byId('orphanDiscard', HTMLButtonElement)
  const orphanKeep = byId('orphanKeep', HTMLButtonElement)
  // The anchored text a rewrite may replace. Text-only elements are edited on
  // the page itself (inline); popRewrite then mirrors that draft and stays
  // hidden. Anything else that has text shows popRewrite, prefilled.
  let rewritable: string | null = null
  let inlineEditing = false
  // The handshake generation the page edit started in.
  let inlineGeneration = 0
  function setRewriteMode(inline: boolean) {
    inlineEditing = inline && rewritable !== null
    popover.classList.toggle('rewriting', rewritable !== null)
    popover.classList.toggle('inline', inlineEditing)
    byId('popTextLabel', HTMLElement).textContent = t(
      rewritable !== null ? 'preview.commentOptional' : 'preview.editorLabel',
    )
  }
  // What the reader has entered: a comment, a changed rewrite, or both.
  function entryRewrite(): PreviewRewrite | null {
    if (rewritable === null) return null
    // Kept exactly as typed: boundary spaces can be part of the wording.
    const proposed = popRewrite.value
    // A textarea stores line breaks as LF; untouched text is not a rewrite.
    return proposed === rewritable.replace(/\r\n?/g, '\n')
      ? null
      : { original: rewritable, proposed }
  }
  function entryHasContent() {
    return Boolean(popText.value.trim()) || entryRewrite() !== null
  }
  function entryKey() {
    const rewrite = entryRewrite()
    return JSON.stringify([
      popText.value.trim(),
      rewrite ? rewrite.proposed : null,
    ])
  }
  popText.placeholder = t('preview.inputPlaceholder')
  const threadsEl = byId('threads', HTMLElement)
  const panelEmpty = byId('panelEmpty', HTMLElement)
  const pendingCount = byId('pendingCount', HTMLElement)
  const submitBar = byId('submitBar', HTMLElement)
  const submitBtn = byId('submitBtn', HTMLButtonElement)
  const batchStatus = byId('batchStatus', HTMLElement)
  const batchText = byId('batchText', HTMLElement)
  const endedBody = byId('endedBody', HTMLElement)
  endedBody.innerHTML = t('preview.ended.body', { command: '__CMD__' }).replace(
    '__CMD__',
    '<code></code>',
  )
  inside(endedBody, 'code', HTMLElement).textContent = CONFIG.resumeCommand

  let annotations: PreviewAnnotation[] = []
  let annotationVersion = 0
  let agent: AgentView = { state: 'manual_required' }
  let pendingAnchor: LocatedAnchor | null = null
  let annotateMode = true
  let revision: string | null = null
  let pendingReload: string | null = null
  let orphanedThreads = new Set<string>()
  let checkingThreads = new Set<string>()
  let lastVerifiedAnchors: string | null = null
  // URL screen of an interactive document, as the reporter last observed it.
  let currentScreen = ''
  // Comments whose screen the document could not show again. They stay
  // stored and are not offered for bulk discard.
  let unrestorableThreads = new Set<string>()
  let screenAfterReload: string | null = null
  let pingAfterVerify: string | null = null
  let pendingRestore: PendingRestore | null = null
  let verificationId = 0
  let verificationGeneration = -1
  let batchWorkingCount = 0
  function renderBatchStatus() {
    if (agent.state === 'processing') {
      batchText.textContent = tCount('preview.batchWorking', batchWorkingCount)
      return
    }
    if (agent.state === 'queued') {
      const key =
        agent.provider === 'codex'
          ? 'preview.batchQueuedCodex'
          : agent.provider === 'claude_code'
            ? 'preview.batchQueuedClaude'
            : agent.provider === 'cursor'
              ? 'preview.batchQueuedCursor'
              : 'preview.batchQueued'
      batchText.textContent = tCount(key, batchWorkingCount)
      return
    }
    if (agent.state === 'failed') {
      const key =
        agent.provider === 'codex'
          ? 'preview.batchFailedCodex'
          : agent.provider === 'claude_code'
            ? 'preview.batchFailedClaude'
            : agent.provider === 'cursor'
              ? 'preview.batchFailedCursor'
              : 'preview.batchFailed'
      batchText.textContent = tCount(key, batchWorkingCount)
      return
    }
    const key =
      agent.provider === 'claude_code'
        ? 'preview.batchManualClaude'
        : agent.provider === 'cursor'
          ? 'preview.batchManualCursor'
          : 'preview.batchManual'
    batchText.textContent = tCount(key, batchWorkingCount)
  }
  let ended = false

  // --- iframe protocol ----------------------------------------------------
  let documentGeneration = 0
  let previewCapability = ''
  let sendSequence = 0
  let receiveSequence = 0
  let sharePopup: Window | null = null
  function postToFrame(message: { kind: string } & Record<string, unknown>) {
    try {
      frame.contentWindow?.postMessage(
        Object.assign(
          {
            source: CONFIG.readySource,
            previewCapability,
            documentGeneration,
            sequence: ++sendSequence,
          },
          message,
        ),
        '*',
      )
    } catch (error) {}
  }
  function readyPayload() {
    return {
      kind: CONFIG.readyKind,
      challenge: previewCapability,
      textAnchorsEnabled: true,
      commentLabels: {},
    }
  }
  let acknowledgedGeneration = 0
  function acknowledgeFrame() {
    documentGeneration++
    previewCapability = Array.from(
      crypto.getRandomValues(new Uint8Array(32)),
      (byte) => byte.toString(16).padStart(2, '0'),
    ).join('')
    sendSequence = 0
    receiveSequence = 0
    postToFrame(readyPayload())
  }
  function isAnnouncement(data: Record<string, unknown>) {
    return (
      data.source === 'artifactshare' &&
      data.kind === 'ready' &&
      Object.keys(data).length === 2
    )
  }

  window.addEventListener('message', (event) => {
    // The share dialog runs on its own origin and may only report that the
    // share finished; everything else must come from the artifact frame.
    const data = event.data || {}
    if (data.source === 'artifactshare-preview-share') {
      if (
        !sharePopup ||
        event.source !== sharePopup ||
        event.origin !== CONFIG.shareOrigin
      )
        return
      // "Preview ended" has to be true for the agent too: without the stop,
      // the process keeps serving and pending next polls never receive
      // session_ended.
      if (data.kind === 'share-finished' && !ended) {
        api('POST', '/api/agent/stop')
        showEnded()
      }
      return
    }
    // Only the artifact frame may drive the annotation UI. Without the source
    // check any page that opens this port can post a crafted element-annotate
    // and steer what the user is about to write into the store.
    if (event.source !== frame.contentWindow) return
    if (ended || event.origin !== 'null') return
    if (isAnnouncement(data)) {
      acknowledgeFrame()
      return
    }
    if (!previewCapability) return
    const message = parsePreviewObservation(data)
    if (
      !message ||
      message.previewCapability !== previewCapability ||
      message.documentGeneration !== documentGeneration ||
      message.sequence <= receiveSequence
    )
      return
    receiveSequence = message.sequence
    if (message.kind === 'element-annotate') {
      if (!annotateMode) return
      if (cancelAddFocusRestore) cancelAddFocusRestore()
      openPopover(
        {
          kind: 'element',
          state: 'attached',
          selector: message.selector,
          label: message.label,
          contextText: message.contextText,
          ...(message.ownTextHash !== undefined
            ? {
                ownTextHash: message.ownTextHash,
                ownTextExcerpt: message.ownTextExcerpt,
              }
            : { ownText: message.ownText }),
          tagName: message.tagName,
          ...(currentScreen ? { screen: currentScreen } : {}),
        },
        message.label,
        message.rect,
        message.sequence,
        message.editable === true,
      )
    } else if (message.kind === 'edit-text') {
      if (
        !inlineEditing ||
        savePending ||
        !pendingAnchor ||
        message.pickSequence !== targetPickSequence
      )
        return
      popRewrite.value = message.text
      popAdd.disabled = false
    } else if (message.kind === 'ready') {
      // A later handshake from a document that is not editing (a reload or
      // navigation) means the page edit is gone.
      if (
        inlineEditing &&
        documentGeneration > inlineGeneration &&
        message.editing !== true
      )
        leaveInline()
      if (acknowledgedGeneration !== documentGeneration) {
        acknowledgedGeneration = documentGeneration
        postToFrame({ kind: 'annotate-mode', enabled: annotateMode })
        // The CLI preview has no external-link interstitial; open links directly.
        postToFrame({ kind: 'external-link-policy', mode: 'direct' })
        lastVerifiedAnchors = null
        checkOrphans()
      }
    } else if (message.kind === 'edit-ended') {
      // The page edit could not start or was removed; popRewrite already
      // holds the latest draft.
      // Only about the pick being edited now, not an earlier one.
      if (
        !inlineEditing ||
        !pendingAnchor ||
        message.pickSequence !== targetPickSequence
      )
        return
      leaveInline()
      // Typing meant for the page continues in the field, not the document.
      if (!savePending && !popover.contains(document.activeElement)) {
        window.focus()
        popRewrite.focus()
      }
    } else if (message.kind === 'edit-key') {
      if (
        !inlineEditing ||
        !pendingAnchor ||
        message.pickSequence !== targetPickSequence
      )
        return
      if (message.key === 'commit') addAnnotation()
      else if (message.key === 'cancel') hidePopover(true)
      else {
        window.focus()
        popText.focus()
      }
    } else if (message.kind === 'screen') {
      onScreen(message.screen)
    } else if (message.kind === 'screen-shown') {
      onScreenShown(message.screen, message.outcome)
    } else if (message.kind === 'annotation-geometry') {
      if (!pendingAnchor || message.pickSequence !== targetPickSequence) return
      targetRect = message.rect
      positionPopover()
    } else if (message.kind === 'anchor-verdicts') {
      if (
        message.verificationId !== verificationId ||
        !Number.isSafeInteger(message.generation) ||
        message.generation <= verificationGeneration
      )
        return
      verificationGeneration = message.generation
      applyAnchorVerdicts(message.verdicts)
    } else if (message.kind === 'text-selection') {
      // The reporter keeps emitting selections so normal reading still works;
      // only annotation mode turns one into a comment.
      if (!annotateMode) return
      if (cancelAddFocusRestore) cancelAddFocusRestore()
      openPopover(
        {
          kind: 'text',
          state: 'attached',
          position_state: 'attached',
          selectorFormat: message.selectorFormat,
          textHash: message.textHash,
          ambiguousAtCreation: message.ambiguousAtCreation,
          quotedText: message.quotedText,
          prefixText: message.prefixText,
          suffixText: message.suffixText,
          textStart: message.textStart,
          textEnd: message.textEnd,
          cssPath: message.cssPath,
          ...(currentScreen ? { screen: currentScreen } : {}),
        },
        message.quotedText,
        message.rect,
        message.sequence,
      )
    }
  })

  // --- popover ------------------------------------------------------------
  let cancelAddFocusRestore: (() => void) | null = null
  let savePending = false
  let saveFailed = false
  // Text that reconciliation confirmed as already saved for this attempt.
  let confirmedSavedKey: string | null = null
  let unconfirmedSave: SaveAttempt | null = null
  let targetRect: Rect | null = null
  let targetPickSequence: number | null = null
  function positionPopover() {
    if (ended || !popover.classList.contains('show')) return
    const viewport = window.visualViewport
    const left = (viewport ? viewport.offsetLeft : 0) + 8
    const top = (viewport ? viewport.offsetTop : 0) + 8
    const width = viewport ? viewport.width : window.innerWidth
    const height = viewport ? viewport.height : window.innerHeight
    popover.style.maxHeight = Math.max(0, height - 16) + 'px'
    popover.style.maxWidth = Math.max(0, width - 16) + 'px'
    const box = popover.getBoundingClientRect()
    const frameRect = frame.getBoundingClientRect()
    const targetTop = frameRect.top + (targetRect ? targetRect.top : 60)
    const above = targetTop - box.height - 8
    const preferred =
      above >= top
        ? above
        : targetTop + (targetRect ? targetRect.height : 0) + 8
    popover.style.left =
      Math.max(
        left,
        Math.min(
          frameRect.left + (targetRect ? targetRect.left : 40),
          left + width - 16 - (box.width || 300),
        ),
      ) + 'px'
    popover.style.top =
      Math.max(top, Math.min(preferred, top + height - 16 - box.height)) + 'px'
  }
  window.addEventListener('resize', positionPopover)
  window.addEventListener('orientationchange', positionPopover)
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', positionPopover)
    window.visualViewport.addEventListener('scroll', positionPopover)
  }
  function openPopover(
    anchor: LocatedAnchor,
    label: string,
    rect: Rect,
    pickSequence: number,
    editable = false,
  ) {
    if (ended) return
    if (savePending || saveFailed || (pendingAnchor && entryHasContent())) {
      popStatus.textContent = t(
        pendingReload !== null
          ? 'preview.updateQueued'
          : savePending
            ? 'preview.savePending'
            : 'preview.entryBlocked',
      )
      positionPopover()
      return
    }
    popStatus.textContent =
      pendingReload !== null ? t('preview.updateQueued') : ''
    popError.textContent = ''
    pendingAnchor = anchor
    popTarget.textContent = label
    targetRect = rect
    targetPickSequence = pickSequence
    postToFrame({ kind: 'track-annotation-pick', pickSequence })
    popText.value = ''
    rewritable = rewritableText(anchor)
    popRewrite.value = rewritable === null ? '' : rewritable
    setRewriteMode(editable && anchor.kind === 'element')
    if (!inlineEditing) resumeOrphanCheck()
    popover.classList.add('show')
    positionPopover()
    // Inline, the reader is already typing on the page (Tab comes here).
    inlineGeneration = documentGeneration
    if (inlineEditing) postToFrame({ kind: 'inline-edit', pickSequence })
    else popText.focus()
  }
  // The page took the edited element away: keep the draft in the field.
  function resumeOrphanCheck() {
    if (!orphanCheckDeferred) return
    const showChecking = orphanCheckDeferred === 'show'
    orphanCheckDeferred = null
    checkOrphans(showChecking)
  }
  function leaveInline() {
    if (!inlineEditing) return
    setRewriteMode(false)
    positionPopover()
    resumeOrphanCheck()
  }
  function hidePopover(flushReload = false) {
    if (savePending || ended) return
    popover.classList.remove('show')
    inlineEditing = false
    resumeOrphanCheck()
    saveFailed = false
    confirmedSavedKey = null
    unconfirmedSave = null
    popAdd.textContent = t('preview.add')
    popAdd.disabled = false
    pendingAnchor = null
    targetPickSequence = null
    postToFrame({ kind: 'track-annotation-pick', pickSequence: null })
    if (flushReload && pendingReload !== null) {
      const target = pendingReload
      pendingReload = null
      reloadFrame(target)
    }
  }
  popCancel.addEventListener('click', () => hidePopover(true))
  for (const field of [popText, popRewrite]) {
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey))
        addAnnotation()
      if (event.key === 'Escape') hidePopover(true)
    })
    field.addEventListener('input', () => {
      if (!savePending && !ended) popAdd.disabled = false
    })
  }
  popAdd.addEventListener('click', addAnnotation)
  async function checkUnconfirmedSave(restoreFocus: () => boolean) {
    const refreshed = await reconcileAnnotations()
    if (ended) return
    const attempt = unconfirmedSave
    if (!attempt) return
    const found = annotations.some(
      (annotation) =>
        !attempt.threads.has(annotation.thread) &&
        annotation.comment === attempt.comment &&
        JSON.stringify(annotation.rewrite || null) ===
          JSON.stringify(attempt.rewrite || null) &&
        annotation.anchor &&
        Object.entries(attempt.anchor).every(
          ([key, value]) =>
            (annotation.anchor as Record<string, unknown>)[key] === value,
        ),
    )
    savePending = false
    saveFailed = true
    confirmedSavedKey = found ? attempt.key : null
    popAdd.disabled = found && entryKey() === attempt.key
    popAdd.textContent = t(
      refreshed || found ? 'preview.add' : 'preview.checkSave',
    )
    popError.textContent = t(
      found
        ? 'preview.annotationAlreadySaved'
        : refreshed
          ? 'preview.annotationSaveFailed'
          : 'preview.annotationSaveUnknown',
    )
    // A failed read must never turn the next click into another write.
    if ((refreshed && !found) || (found && entryKey() !== attempt.key))
      unconfirmedSave = null
    positionPopover()
    if (restoreFocus()) {
      // Firefox can retain the artifact browsing context after a blocked pick.
      // Reclaim it only for this failed Add, unless the user moved away during
      // the request. Focusing the textarea alone does not cross that boundary.
      window.focus()
      popText.focus()
    }
  }
  async function addAnnotation() {
    const comment = popText.value.trim()
    const rewrite = entryRewrite()
    if (ended || (!comment && !rewrite) || !pendingAnchor || savePending) return
    // Explicit Add owns the editor before tracking this attempt. Firefox may
    // still have the opaque frame active after a blocked annotation pick.
    window.focus()
    popText.focus()
    // Disabling Add may drop focus to the document. Restore that lost focus,
    // but do not override a deliberate move while the request is pending.
    let focusMoved = false
    const observeFocus = (event: FocusEvent) => {
      if (
        event.target !== document.body &&
        event.target !== popText &&
        event.target !== popRewrite &&
        event.target !== popAdd
      )
        focusMoved = true
    }
    const movedAway = () => {
      focusMoved = true
    }
    document.addEventListener('focusin', observeFocus)
    cancelAddFocusRestore = movedAway
    try {
      savePending = true
      // Freeze the submitted text until acknowledgement/reconciliation finishes.
      // Keep it selectable, including when the session ends during the request.
      popText.readOnly = true
      popRewrite.readOnly = true
      if (inlineEditing) postToFrame({ kind: 'inline-edit-lock', locked: true })
      popText.setAttribute('aria-busy', 'true')
      popCancel.disabled = true
      popStatus.textContent = t(
        pendingReload !== null ? 'preview.updateQueued' : 'preview.savePending',
      )
      positionPopover()
      popAdd.textContent = t('preview.savePending')
      popAdd.disabled = true
      window.addEventListener('blur', movedAway)
      popText.addEventListener('blur', movedAway, true)
      popRewrite.addEventListener('blur', movedAway, true)
      if (unconfirmedSave) {
        await checkUnconfirmedSave(() => !focusMoved)
        return
      }
      const attempt: SaveAttempt = {
        anchor: pendingAnchor,
        comment,
        rewrite,
        key: entryKey(),
        threads: new Set(annotations.map((annotation) => annotation.thread)),
      }
      const result = await api<{ annotation?: { thread?: unknown } }>(
        'POST',
        '/api/annotations',
        { anchor: pendingAnchor, comment, ...(rewrite ? { rewrite } : {}) },
        false,
      )
      if (ended) return
      if (
        !result ||
        !result.annotation ||
        typeof result.annotation.thread !== 'string' ||
        !result.annotation.thread
      ) {
        unconfirmedSave = attempt
        await checkUnconfirmedSave(() => !focusMoved)
        return
      }
      savePending = false
      popAdd.disabled = false
      popError.textContent = ''
      popText.value = ''
      popRewrite.value = ''
      hidePopover(true)
    } finally {
      popText.readOnly = ended
      popRewrite.readOnly = ended
      // Still open after a failure: the page text can be edited again.
      if (inlineEditing && !ended && pendingAnchor)
        postToFrame({ kind: 'inline-edit-lock', locked: false })
      popText.removeAttribute('aria-busy')
      popCancel.disabled = ended
      popStatus.textContent =
        !ended && pendingReload !== null ? t('preview.updateQueued') : ''
      positionPopover()
      document.removeEventListener('focusin', observeFocus)
      window.removeEventListener('blur', movedAway)
      popText.removeEventListener('blur', movedAway, true)
      popRewrite.removeEventListener('blur', movedAway, true)
      cancelAddFocusRestore = null
    }
  }

  // --- API ----------------------------------------------------------------
  async function reconcileAnnotations() {
    const version = annotationVersion
    try {
      const response = await fetch('/api/annotations', { cache: 'no-store' })
      if (!response.ok) return false
      const data = (await response.json()) as AnnotationsSnapshot | null
      // An incoming event or another completed read supersedes this snapshot.
      // Returning false also keeps an unknown save from becoming a new POST.
      if (
        ended ||
        version !== annotationVersion ||
        !data ||
        !Array.isArray(data.annotations)
      )
        return false
      annotationVersion++
      if (
        JSON.stringify(annotations) !== JSON.stringify(data.annotations) ||
        (data.agent && JSON.stringify(agent) !== JSON.stringify(data.agent))
      ) {
        annotations = data.annotations
        agent = data.agent || agent
        renderPanel()
        checkOrphans()
      }
      return true
    } catch (error) {
      return false
    }
  }
  async function api<T = unknown>(
    method: string,
    path: string,
    bodyValue?: unknown,
    reportFailure = true,
  ): Promise<T | null> {
    if (ended) return null
    const operationError = byId('operationError', HTMLElement)
    operationError.textContent = ''
    const focused = document.activeElement
    const submittedThreads =
      path === '/api/annotations/submit'
        ? new Set(
            annotations
              .filter((annotation) => annotation.status === 'draft')
              .map((annotation) => annotation.thread),
          )
        : null
    const headers = {
      'content-type': 'application/json',
      [MUTATION_HEADER]: '1',
    }
    try {
      const response = await fetch(path, {
        method,
        headers,
        body: bodyValue === undefined ? '{}' : JSON.stringify(bodyValue),
      })
      if (!response.ok) throw new Error('operation failed')
      return (await response.json()) as T
    } catch (error) {
      if (reportFailure) {
        await reconcileAnnotations()
        if (ended) return null
        const submitted =
          submittedThreads &&
          annotations.some(
            (annotation) =>
              submittedThreads.has(annotation.thread) &&
              annotation.status !== 'draft',
          )
        operationError.textContent = t(
          submitted ? 'preview.submitUnconfirmed' : 'preview.operationFailed',
        )
        if (
          document.activeElement === document.body &&
          focused &&
          (!focused.isConnected ||
            (focused instanceof HTMLButtonElement && focused.disabled))
        ) {
          operationError.tabIndex = -1
          operationError.focus()
        }
      }
      return null
    }
  }

  // --- panel rendering ----------------------------------------------------
  function anchorLabel(anchor: PreviewAnchor | null | undefined) {
    if (!anchor) return ''
    if (anchor.kind === 'element') return anchor.label
    if (anchor.kind === 'text') return '"' + anchor.quotedText + '"'
    return CONFIG.fileName
  }
  function stateLabel(status: PreviewAnnotationStatus) {
    if (status === 'draft') return t('preview.stateDraft')
    if (status === 'requested') {
      return agent.state === 'queued'
        ? t('preview.stateQueued')
        : t('preview.stateSaved')
    }
    if (status === 'in_progress') return t('preview.stateWorking')
    if (status === 'resolved') return t('preview.stateResolved')
    return t('preview.stateDismissed')
  }
  const threadViews = new Map<string, ThreadView>()
  function annotationOf(threadId: string) {
    return annotations.find((entry) => entry.thread === threadId) || null
  }
  function setText(node: Node, text: string) {
    if (node.textContent !== text) node.textContent = text
  }
  function setClass(element: Element, name: string) {
    if (element.className !== name) element.className = name
  }
  function firstByKey<T>(items: T[], keyOf: (item: T) => string) {
    const seen = new Set<string>()
    return items.filter((item) => {
      const key = keyOf(item)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
  function placeChildren(parent: Node, nodes: Node[]) {
    const wanted = new Set<Node>(nodes)
    let child = parent.firstChild
    while (child) {
      const after = child.nextSibling
      if (!wanted.has(child)) parent.removeChild(child)
      child = after
    }
    let next = parent.firstChild
    nodes.forEach((node) => {
      if (next === node) {
        next = node.nextSibling
        return
      }
      parent.insertBefore(node, next)
    })
  }
  function threadView(threadId: string): ThreadView {
    const existing = threadViews.get(threadId)
    if (existing) return existing
    const root = document.createElement('div')
    root.className = 'thread'
    root.dataset.thread = threadId
    const head = document.createElement('div')
    head.className = 'head'
    const num = document.createElement('span')
    num.className = 'num'
    const label = document.createElement('span')
    label.className = 'anchor-label'
    const state = document.createElement('span')
    state.className = 'state'
    head.append(num, label, state)
    root.appendChild(head)
    root.addEventListener('click', () => {
      const current = annotationOf(threadId)
      if (!current) return
      if (onOtherScreen(current)) {
        restoreScreen(current)
        return
      }
      if (current.anchor && current.anchor.kind === 'element') {
        if (!orphanedThreads.has(threadId) && !checkingThreads.has(threadId))
          postToFrame({
            kind: 'element-ping',
            selector: current.anchor.selector,
          })
      }
    })
    const view: ThreadView = {
      root,
      head,
      num,
      label,
      state,
      action: '',
      button: null,
      screenLink: null,
      rewrite: null,
      messages: new Map(),
    }
    threadViews.set(threadId, view)
    return view
  }
  function headActionOf(status: PreviewAnnotationStatus) {
    if (status === 'draft') return 'draft-del'
    if (status === 'resolved' || status === 'dismissed') return 'reopen-btn'
    return ''
  }
  function updateHeadAction(
    view: ThreadView,
    threadId: string,
    action: string,
  ) {
    if (view.action === action) return
    view.action = action
    if (view.button) view.button.remove()
    view.button = null
    if (!action) return
    const button = document.createElement('button')
    button.className = action
    const path = '/api/annotations/' + encodeURIComponent(threadId)
    if (action === 'draft-del') {
      button.textContent = t('preview.delete')
      button.addEventListener('click', (event) => {
        event.stopPropagation()
        api('DELETE', path)
      })
    } else {
      button.textContent = t('preview.reopen')
      button.title = t('preview.reopenNote')
      button.addEventListener('click', (event) => {
        event.stopPropagation()
        api('POST', path + '/reopen')
      })
    }
    view.button = button
    view.head.appendChild(button)
  }
  function screenLinkOf(view: ThreadView, threadId: string) {
    if (view.screenLink) return view.screenLink
    // Its own wrapping line, and a real button so keyboards can go there.
    const go = document.createElement('button')
    go.type = 'button'
    go.className = 'screen-link'
    go.textContent = t('preview.positionOtherScreen')
    go.addEventListener('click', (event) => {
      event.stopPropagation()
      const current = annotationOf(threadId)
      if (current) restoreScreen(current)
    })
    view.screenLink = go
    return go
  }
  function rewriteOf(view: ThreadView, rewrite: PreviewRewrite) {
    if (!view.rewrite) {
      // The reader's own wording, shown before and after.
      const root = document.createElement('div')
      root.className = 'rewrite'
      const who = document.createElement('span')
      who.className = 'who'
      who.textContent = t('preview.rewriteHeading')
      const before = document.createElement('del')
      const after = document.createElement('ins')
      root.append(who, before, document.createTextNode(' → '), after)
      view.rewrite = { root, before, after }
    }
    setText(view.rewrite.before, rewrite.original)
    setText(view.rewrite.after, rewrite.proposed || t('preview.rewriteRemoved'))
    return view.rewrite.root
  }
  function messageOf(view: ThreadView, message: PreviewThreadMessage) {
    let node = view.messages.get(message.id)
    if (!node) {
      const root = document.createElement('div')
      const who = document.createElement('span')
      who.className = 'who'
      const text = document.createTextNode('')
      root.append(who, text)
      node = { root, who, body: text }
      view.messages.set(message.id, node)
    }
    setClass(node.root, message.author === 'agent' ? 'msg agent' : 'msg')
    setText(
      node.who,
      message.author === 'agent' ? t('preview.agentName') : t('preview.you'),
    )
    setText(node.body, message.body)
    return node.root
  }
  function renderPanel() {
    if (ended) return
    const ordered = firstByKey(
      annotations.slice().reverse(),
      (annotation) => annotation.thread,
    )
    const live = new Set(ordered.map((annotation) => annotation.thread))
    threadViews.forEach((view, threadId) => {
      if (!live.has(threadId)) threadViews.delete(threadId)
    })
    const roots = ordered.map((annotation, index) => {
      const view = threadView(annotation.thread)
      const needsCheck =
        orphanedThreads.has(annotation.thread) ||
        unrestorableThreads.has(annotation.thread)
      setClass(
        view.root,
        'thread' +
          (annotation.status === 'in_progress' ? ' working' : '') +
          (annotation.status === 'resolved' ? ' resolved' : '') +
          (annotation.status === 'dismissed' ? ' dismissed' : '') +
          (needsCheck ? ' orphaned' : ''),
      )
      setText(view.num, String(ordered.length - index))
      let label = anchorLabel(annotation.anchor)
      if (checkingThreads.has(annotation.thread))
        label += ' · ' + t('preview.positionChecking')
      else if (needsCheck) label += ' · ' + t('preview.positionNeedsCheck')
      setText(view.label, label)
      setText(view.state, stateLabel(annotation.status))
      updateHeadAction(view, annotation.thread, headActionOf(annotation.status))
      const children: Node[] = [view.head]
      if (onOtherScreen(annotation))
        children.push(screenLinkOf(view, annotation.thread))
      if (annotation.rewrite) children.push(rewriteOf(view, annotation.rewrite))
      const messages = firstByKey(
        annotation.messages || [],
        (message) => message.id,
      )
      const liveMessages = new Set(messages.map((message) => message.id))
      view.messages.forEach((node, id) => {
        if (!liveMessages.has(id)) view.messages.delete(id)
      })
      messages.forEach((message) => {
        children.push(messageOf(view, message))
      })
      placeChildren(view.root, children)
      return view.root
    })
    placeChildren(threadsEl, roots)
    panelEmpty.style.display = annotations.length === 0 ? '' : 'none'
    const drafts = annotations.filter((entry) => entry.status === 'draft')
    const hasActiveBatch = annotations.some(
      (entry) => entry.status === 'requested' || entry.status === 'in_progress',
    )
    submitBtn.textContent = tCount('preview.requestFixes', drafts.length)
    submitBtn.disabled = hasActiveBatch
    submitBar.classList.toggle('show', drafts.length > 0)
    const open = annotations.filter(
      (entry) => entry.status !== 'resolved' && entry.status !== 'dismissed',
    )
    pendingCount.textContent = String(open.length)
    pendingCount.classList.toggle('show', open.length > 0)
    updateBatchStatus()
  }

  // --- batch status -------------------------------------------------------
  function updateBatchStatus() {
    const working = annotations.filter(
      (entry) => entry.status === 'requested' || entry.status === 'in_progress',
    )
    if (working.length === 0) {
      batchStatus.classList.remove('show')
      batchStatus.classList.remove('manual')
      batchStatus.classList.remove('error')
      batchText.textContent = ''
      return
    }
    batchStatus.classList.add('show')
    batchStatus.classList.toggle('static', agent.state !== 'processing')
    batchStatus.classList.toggle('manual', agent.state === 'manual_required')
    batchStatus.classList.toggle('error', agent.state === 'failed')
    batchWorkingCount = working.length
    renderBatchStatus()
  }

  submitBtn.addEventListener('click', () => {
    api('POST', '/api/annotations/submit')
  })
  byId('discardAll', HTMLButtonElement).addEventListener('click', () => {
    api('POST', '/api/annotations/discard-drafts')
  })

  // --- annotate mode toggle -----------------------------------------------
  const modeToggle = byId('modeToggle', HTMLButtonElement)
  modeToggle.addEventListener('click', () => {
    annotateMode = !annotateMode
    body.classList.toggle('annotate', annotateMode)
    modeToggle.setAttribute('aria-checked', String(annotateMode))
    postToFrame({ kind: 'annotate-mode', enabled: annotateMode })
    // The page edit ends with comment mode; a draft stays in the field.
    if (!annotateMode) leaveInline()
    if (!entryHasContent() && !saveFailed && pendingReload === null)
      hidePopover()
  })

  // --- screens (URL state of interactive documents) ----------------------
  function onScreen(screen: string) {
    if (screenAfterReload !== null) {
      const target = screenAfterReload
      screenAfterReload = null
      // A reload starts on the default screen; return to where the reader was.
      if (target !== screen)
        postToFrame({ kind: 'show-screen', screen: target })
    }
    if (screen === currentScreen) return
    currentScreen = screen
    lastVerifiedAnchors = null
    checkOrphans(false)
  }
  // The stored screen decides, for every comment including finished ones.
  function onOtherScreen(annotation: PreviewAnnotation) {
    const anchor = annotation.anchor
    return (
      Boolean(anchor) &&
      anchor.kind !== 'artifact' &&
      (anchor.screen || '') !== currentScreen
    )
  }
  function showTarget(annotation: PreviewAnnotation) {
    if (annotation.anchor.kind === 'element')
      postToFrame({
        kind: 'element-ping',
        selector: annotation.anchor.selector,
      })
    else if (annotation.anchor.kind === 'text')
      postToFrame({ kind: 'scroll-to-comment', threadId: annotation.thread })
  }
  // Never attach the comment to another screen's element; mark it as
  // needing a check instead.
  function markUnrestorable(thread: string) {
    unrestorableThreads.add(thread)
    renderPanel()
  }
  // The frame reports whether the screen was shown, could not be shown, or
  // the reader moved on first. A frame that never answers changes nothing.
  function armRestoreTimer() {
    const restoring = pendingRestore
    if (!restoring) return
    clearTimeout(restoring.timer)
    restoring.timer = setTimeout(() => {
      if (pendingRestore === restoring) pendingRestore = null
    }, 5000)
  }
  function onScreenShown(screen: string, outcome: string) {
    if (!pendingRestore || screen !== pendingRestore.target) return
    const restoring = pendingRestore
    clearTimeout(restoring.timer)
    pendingRestore = null
    if (outcome === 'not-shown') {
      markUnrestorable(restoring.thread)
      return
    }
    if (outcome !== 'shown') return
    const restored = annotations.find(
      (entry) => entry.thread === restoring.thread,
    )
    if (
      restored &&
      (restored.status === 'resolved' || restored.status === 'dismissed')
    )
      showTarget(restored)
    else pingAfterVerify = restoring.thread
    lastVerifiedAnchors = null
    checkOrphans()
  }
  function restoreScreen(annotation: PreviewAnnotation) {
    if (pendingRestore) clearTimeout(pendingRestore.timer)
    const target =
      annotation.anchor.kind === 'artifact'
        ? ''
        : annotation.anchor.screen || ''
    pendingRestore = { thread: annotation.thread, target, timer: undefined }
    armRestoreTimer()
    postToFrame({ kind: 'show-screen', screen: target })
  }

  // --- reload + orphan handling ------------------------------------------
  function reloadFrame(nextRevision: string | null) {
    if (
      ended ||
      savePending ||
      saveFailed ||
      (pendingAnchor && entryHasContent())
    )
      return
    previewCapability = ''
    hidePopover()
    // A restore in progress continues on the reloaded document, with a fresh
    // allowance for it to load.
    screenAfterReload = pendingRestore ? pendingRestore.target : currentScreen
    if (pendingRestore) armRestoreTimer()
    verificationId++
    verificationGeneration = -1
    let scrollY = 0
    try {
      scrollY = frame.contentWindow?.scrollY || 0
    } catch (error) {}
    const restore = () => {
      try {
        frame.contentWindow?.scrollTo(0, scrollY)
      } catch (error) {}
      frame.removeEventListener('load', restore)
    }
    frame.addEventListener('load', restore)
    frame.src = '/artifact?rev=' + encodeURIComponent(nextRevision || '')
  }

  // Anchors are measured once a page edit ends; asking now would only show
  // every comment as being checked.
  let orphanCheckDeferred: 'show' | 'quiet' | null = null
  function checkOrphans(showChecking = true) {
    if (inlineEditing) {
      orphanCheckDeferred =
        orphanCheckDeferred === 'show' || showChecking ? 'show' : 'quiet'
      return
    }
    // The frame captured these anchors, so it also decides whether they still
    // resolve: re-implementing the rules here would let capture and
    // verification drift apart. Resolved and dismissed threads are excluded —
    // their target was supposed to change.
    const pending = annotations.flatMap((annotation) => {
      if (annotation.status === 'resolved' || annotation.status === 'dismissed')
        return []
      const anchor = annotation.anchor
      return anchor && anchor.kind !== 'artifact'
        ? [{ thread: annotation.thread, anchor }]
        : []
    })
    const key = JSON.stringify(
      pending.map((annotation) => {
        const selector: Record<string, unknown> = { ...annotation.anchor }
        delete selector.state
        delete selector.position_state
        return { thread: annotation.thread, ...selector }
      }),
    )
    if (key === lastVerifiedAnchors) return
    lastVerifiedAnchors = key
    // A screen change re-verifies quietly: the panel keeps its labels.
    if (showChecking)
      checkingThreads = new Set(pending.map((annotation) => annotation.thread))
    renderPanel()
    verificationId++
    verificationGeneration = -1
    const request = {
      verificationId,
      kind: 'verify-anchors',
      anchors: pending.map((annotation) =>
        Object.assign({ thread: annotation.thread }, annotation.anchor),
      ),
    }
    // Highlight only this screen's quotes: another screen may repeat the text.
    postToFrame({
      kind: 'comment-highlights',
      textAnchorsEnabled: true,
      highlights: pending
        .filter(
          (a) =>
            a.anchor.kind === 'text' &&
            (a.anchor.screen || '') === currentScreen,
        )
        .map((a) => Object.assign({ threadId: a.thread, count: 1 }, a.anchor)),
    })
    postToFrame(request)
  }

  function applyAnchorVerdicts(verdicts: AnchorVerdict[]) {
    const attached = new Map(
      (verdicts || []).map((v) => [v.thread, v.attached === true]),
    )
    checkingThreads = new Set(
      (verdicts || [])
        .filter((v) => v.position_state === 'checking')
        .map((v) => v.thread),
    )
    // A comment on another screen is neither found nor lost here.
    const otherScreen = new Set(
      (verdicts || [])
        .filter((v) => v.position_state === 'other-screen')
        .map((v) => v.thread),
    )
    const newlyOrphaned: string[] = []
    annotations.forEach((annotation) => {
      if (
        !attached.has(annotation.thread) ||
        checkingThreads.has(annotation.thread) ||
        otherScreen.has(annotation.thread)
      )
        return
      unrestorableThreads.delete(annotation.thread)
      const found = attached.get(annotation.thread)
      if (!found && !orphanedThreads.has(annotation.thread)) {
        newlyOrphaned.push(annotation.thread)
      }
      if (!found) orphanedThreads.add(annotation.thread)
      else orphanedThreads.delete(annotation.thread)
    })
    if (pingAfterVerify !== null) {
      const shown = annotations.find(
        (annotation) => annotation.thread === pingAfterVerify,
      )
      pingAfterVerify = null
      if (shown && attached.get(shown.thread) === true) showTarget(shown)
    }
    // Reporter observations are display-only. Persist only explicit user actions.
    renderPanel()
    if (newlyOrphaned.length > 0) {
      orphanText.textContent = tCount(
        'preview.orphanNotice',
        orphanedThreads.size,
      )
      // The corruption notice borrows this element and hides the button; an
      // orphan notice always offers discarding.
      orphanDiscard.style.display = ''
      orphanNotice.classList.add('show')
    }
  }
  orphanDiscard.addEventListener('click', async () => {
    const threads = Array.from(orphanedThreads)
    const result = await api<{
      results?: Array<{ thread: string; discarded: boolean }>
    }>('POST', '/api/annotations/orphan-discard', { threads })
    if (!result) return
    // The server keeps threads the agent is still working on. Forgetting them
    // here would drop their orphan mark while the fix is still in flight.
    const kept = ((result && result.results) || [])
      .filter((entry) => !entry.discarded)
      .map((entry) => entry.thread)
    orphanedThreads = new Set(kept)
    orphanNotice.classList.remove('show')
    renderPanel()
  })
  orphanKeep.addEventListener('click', () => {
    orphanNotice.classList.remove('show')
  })

  // --- toast + title badge ------------------------------------------------
  const baseTitle = document.title
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  function showToast(text: string) {
    const toast = byId('toast', HTMLElement)
    toast.textContent = text
    toast.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toast.classList.remove('show'), 4000)
  }
  function setTitleBadge(n: number) {
    document.title = n > 0 ? '(' + n + ') ' + baseTitle : baseTitle
  }

  // --- SSE ----------------------------------------------------------------
  const events = new EventSource('/events')
  events.addEventListener('annotations', (event) => {
    try {
      const data = JSON.parse(event.data) as AnnotationsSnapshot
      annotationVersion++
      annotations = data.annotations || []
      agent = data.agent || agent
    } catch (error) {
      return
    }
    renderPanel()
    checkOrphans()
  })
  events.addEventListener('reload', (event) => {
    let data: { revision: string | null }
    try {
      data = JSON.parse(event.data)
    } catch (error) {
      return
    }
    revision = data.revision
    if (popover.classList.contains('show')) {
      pendingReload = revision
      popStatus.textContent = t('preview.updateQueued')
      positionPopover()
    } else {
      reloadFrame(revision)
    }
  })
  events.addEventListener('done', (event) => {
    let data: { threads?: Array<{ selector?: string }> }
    try {
      data = JSON.parse(event.data)
    } catch (error) {
      return
    }
    const threads = data.threads || []
    threads.forEach((item) => {
      if (item.selector)
        postToFrame({ kind: 'element-flash', selector: item.selector })
    })
    showToast(tCount('preview.resolvedToast', threads.length))
    setTitleBadge(threads.length)
    setTimeout(() => setTitleBadge(0), 5000)
  })
  events.addEventListener('session-ended', () => {
    showEnded()
  })
  events.onerror = () => {
    if (ended) return
    fetch('/__preview/session', { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) showEnded()
      })
      .catch(() => showEnded())
  }
  function showEnded() {
    if (ended) return
    ended = true
    postToFrame({ kind: 'track-annotation-pick', pickSequence: null })
    popText.removeAttribute('aria-busy')
    popStatus.textContent = ''
    previewCapability = ''
    events.close()
    const screen = byId('endedScreen', HTMLElement)
    // A comment confirmed as saved is not unsaved work, unless it was edited.
    const confirmedSaved =
      confirmedSavedKey !== null && entryKey() === confirmedSavedKey
    if (
      pendingAnchor &&
      !confirmedSaved &&
      (popText.value || entryRewrite() !== null || savePending || saveFailed)
    ) {
      endedBody.innerHTML = t('preview.ended.unsaved', {
        command: '__CMD__',
      }).replace('__CMD__', '<code></code>')
      inside(endedBody, 'code', HTMLElement).textContent = CONFIG.resumeCommand
      popText.readOnly = true
      popRewrite.readOnly = true
      // The page edit is gone with the session; show the draft so it can be copied.
      leaveInline()
      const row = inside(popover, '.row', HTMLElement)
      row.hidden = true
      row.style.display = 'none'
      inside(screen, '.box', HTMLElement).appendChild(popover)
    }
    document
      .querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button, select')
      .forEach((control) => {
        control.disabled = true
      })
    screen.classList.add('show')
  }

  // --- share --------------------------------------------------------------
  byId('shareBtn', HTMLButtonElement).addEventListener('click', () => {
    if (sharePopup && !sharePopup.closed) {
      sharePopup.focus()
      sharePopup.postMessage(
        { source: 'artifactshare-preview', kind: 'refresh-snapshot' },
        CONFIG.shareOrigin,
      )
      return
    }
    sharePopup = window.open(
      CONFIG.shareOrigin + '/',
      '_blank',
      'width=440,height=560',
    )
  })

  // --- boot ---------------------------------------------------------------
  postToFrame({ kind: CONFIG.helloKind })
  fetch('/api/annotations', { cache: 'no-store' })
    .then((response) => response.json() as Promise<AnnotationsSnapshot | null>)
    .then((data) => {
      if (ended) return
      // Initial SSE can arrive first. Only its annotation state supersedes
      // this read; revision and quarantine metadata still belong to startup.
      if (annotationVersion === 0) {
        annotations = (data && data.annotations) || []
        agent = (data && data.agent) || agent
      }
      revision = data ? (data.revision ?? null) : null
      renderPanel()
      checkOrphans()
      if (data && data.quarantined) {
        // The saved annotations could not be read; say so, or the empty panel
        // reads as "my work was never saved".
        const notice = orphanNotice
        orphanText.textContent = t('preview.corruptNotice')
        // Nothing readable is left to discard, so the button is hidden here.
        orphanDiscard.style.display = 'none'
        orphanKeep.textContent = t('preview.orphanKeep')
        notice.classList.add('show')
      }
    })
    .catch(() => {})
}
