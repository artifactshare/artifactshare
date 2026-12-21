import { installHashTracking } from './hash.js'
import { installCspViolations } from './csp-violations.js'
import { installMediaPermissionRequests } from './media-permissions.js'
import { installCodeCopy, updateMarkdownToc } from './toc.js'
import { installMarkdownOutline } from './outline.js'
import { announce, installMessageListener } from './messaging.js'
import { readEventValue } from './send.js'
import { installAnchorObserver } from './mutations.js'
import { capturePrimordials, type ReporterWindow } from './primordials.js'
import { createReporterState } from './state.js'
import { anchorRoot } from './dom-path.js'
import { sendSelection } from './selection.js'
import {
  schedulePositionBadges,
  hitComment,
  selectThreadFromElement,
  rectFromPointer,
  sendOutsidePointerDown,
} from './badges.js'
import { clearMarks, applyHighlights, verifyAnchors } from './highlights.js'
import { installScreenTracking } from './screen.js'
import {
  clearAnnotateHover,
  markOperating,
  onAnnotateHover,
  onAnnotateClick,
} from './annotate.js'
import { prepareLinkClick, finishLinkClick } from './links.js'
import { endInlineEdit, installInlineEditGuard } from './inline-edit.js'
import { createTextAnchorEngine } from './anchor-engine.js'

export function installReporter(win: ReporterWindow) {
  if (win.parent === win) return
  const primordials = capturePrimordials(win)
  const ctx = createReporterState(win, primordials)
  try {
    let random = new win.Uint8Array(32)
    ctx.win.crypto.getRandomValues(random)
    ctx.documentToken = ctx.primordials
      .arrayMap(random, function (byte: number) {
        return byte.toString(16).padStart(2, '0')
      })
      .join('')
  } catch (e) {
    ctx.documentToken = ''
  }
  installHashTracking(ctx)
  installScreenTracking(ctx)
  installAnchorObserver(ctx)
  installInlineEditGuard(ctx)
  ctx.primordials.addEventListener(ctx.win, 'pagehide', function (event) {
    endInlineEdit(ctx)
    if (readEventValue(ctx, ctx.primordials.persistedGet, event) === true)
      return
    ctx.anchorObserver!.disconnect()
    ctx.win.clearTimeout(ctx.resolveTimer)
    ctx.win.clearTimeout(ctx.checkingTimer)
    ctx.win.cancelAnimationFrame(ctx.badgePositionFrame)
    clearMarks(ctx)
  })
  ctx.doc.addEventListener('click', function (event) {
    let selection = ctx.win.getSelection()
    if (selection && !selection.isCollapsed) return
    let badge = hitComment(ctx, event)
    if (!badge) return
    selectThreadFromElement(
      ctx,
      badge,
      rectFromPointer(ctx, event, badge.getBoundingClientRect()),
    )
    event.preventDefault()
    event.stopPropagation()
  })
  ctx.primordials.addEventListener(
    ctx.doc,
    'mousemove',
    (event: Parameters<typeof onAnnotateHover>[1]) =>
      onAnnotateHover(ctx, event),
    true,
  )
  ctx.primordials.addEventListener(
    ctx.doc,
    'mouseover',
    (event: Parameters<typeof onAnnotateHover>[1]) =>
      onAnnotateHover(ctx, event),
    true,
  )
  ctx.primordials.addEventListener(
    ctx.doc,
    'click',
    (event: Parameters<typeof onAnnotateClick>[1]) =>
      onAnnotateClick(ctx, event),
    true,
  )
  ctx.primordials.addEventListener(
    ctx.win,
    'click',
    (event: MouseEvent) => markOperating(ctx, event),
    true,
  )
  ctx.doc.addEventListener('keydown', function (event) {
    if (event.key === 'Alt' && ctx.annotateModeEnabled) clearAnnotateHover(ctx)
  })
  installMessageListener(ctx)
  const queueSelection = function (event: Event) {
    if (
      ctx.previewCapability &&
      ((event.type === 'mouseup' && (event as MouseEvent).altKey) ||
        (event as KeyboardEvent).key === 'Alt')
    )
      return
    let generation = ctx.locationGeneration
    ctx.win.setTimeout(() => {
      if (generation === ctx.locationGeneration) sendSelection(ctx)
    }, 0)
  }
  ctx.doc.addEventListener('mouseup', queueSelection)
  ctx.doc.addEventListener('keyup', queueSelection)
  let selectingPointer = 'mouse'
  let touchSelectionWithoutMouseupTimer = 0
  ctx.doc.addEventListener(
    'pointerdown',
    (event) => {
      selectingPointer = event.pointerType
    },
    true,
  )
  ctx.doc.addEventListener('selectionchange', () => {
    if (selectingPointer === 'mouse') return
    let selection = ctx.win.getSelection()
    if (!selection || selection.isCollapsed) return
    ctx.win.clearTimeout(touchSelectionWithoutMouseupTimer)
    let generation = ctx.locationGeneration
    // agent-allow(timer): handle drags on iOS and Android fire selectionchange with no end event, so the send waits for the selection to stop moving
    touchSelectionWithoutMouseupTimer = ctx.win.setTimeout(() => {
      if (generation === ctx.locationGeneration) sendSelection(ctx)
    }, 250)
  })
  installCodeCopy(ctx)
  installMarkdownOutline(ctx)
  ctx.primordials.addEventListener(
    ctx.win,
    'click',
    (event: Parameters<typeof prepareLinkClick>[1]) =>
      prepareLinkClick(ctx, event),
    true,
  )
  ctx.primordials.addEventListener(
    ctx.win,
    'click',
    (event: Parameters<typeof finishLinkClick>[1]) =>
      finishLinkClick(ctx, event),
  )
  ctx.doc.addEventListener(
    'pointerdown',
    (event: Parameters<typeof sendOutsidePointerDown>[1]) =>
      sendOutsidePointerDown(ctx, event),
  )
  installCspViolations(ctx)
  installMediaPermissionRequests(ctx)
  ctx.win.addEventListener('resize', () => schedulePositionBadges(ctx))
  ctx.win.addEventListener('scroll', () => schedulePositionBadges(ctx), true)
  ctx.win.addEventListener('load', function () {
    if (!ctx.pendingHighlights.length && !ctx.pendingAnchors.length) return
    let engine = createTextAnchorEngine(anchorRoot(ctx))
    try {
      applyHighlights(ctx, ctx.pendingHighlights, engine)
    } finally {
      verifyAnchors(ctx, ctx.pendingAnchors, engine)
    }
  })
  ctx.win.addEventListener('load', () => schedulePositionBadges(ctx))
  ctx.win.addEventListener('load', () => updateMarkdownToc(ctx))
  ctx.win.addEventListener('scroll', () => updateMarkdownToc(ctx), {
    passive: true,
  })
  if (ctx.doc.fonts && ctx.doc.fonts.ready) {
    ctx.doc.fonts.ready.then(() => schedulePositionBadges(ctx))
  }
  announce(ctx)
  return ctx
}
