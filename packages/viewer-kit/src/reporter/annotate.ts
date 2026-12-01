import type { ReporterState } from './state.js'
import { commentUiSelector } from './anchor-engine.js'
import { cssPath } from './dom-path.js'
import { send } from './send.js'
import { reportScreen } from './screen.js'
import { endInlineEdit, inlineEditable } from './inline-edit.js'
import { ensureAnnotateStyles } from './comment-style.js'
import {
  annotateContextText,
  elementTextIdentity,
  ownText,
} from './element-identity.js'

function annotateTargetFrom(
  ctx: ReporterState,
  eventTarget: EventTarget | null,
) {
  const target = eventTarget as Element | null
  if (!target || target.nodeType !== 1) return null
  if (target === ctx.doc.body || target === ctx.doc.documentElement) return null
  if (ctx.primordials.closest(target, commentUiSelector())) return null
  return target
}

export function clearAnnotateHover(ctx: ReporterState) {
  if (ctx.annotateHoverElement) {
    ctx.annotateHoverElement.classList.remove(
      'as-preview-annotate-hover',
      'as-preview-annotate-text',
    )
    ctx.annotateHoverElement = null
  }
}

function elementLabel(ctx: ReporterState, el: Element) {
  let quote = function (text: string) {
    return '"' + text + '"'
  }
  let tag = el.nodeName.toLowerCase()
  let ariaLabel = el.getAttribute && el.getAttribute('aria-label')
  if (ariaLabel) return tag + ' ' + quote(ariaLabel.trim())
  let text = (el.textContent || '').replace(/\s+/g, ' ').trim()
  if (text)
    return tag + ' ' + quote(text.slice(0, 25) + (text.length > 25 ? '…' : ''))
  if (tag === 'img') {
    let alt = el.getAttribute('alt')
    if (alt) return 'img ' + quote(alt.trim())
  }
  let role = el.getAttribute && el.getAttribute('role')
  if (role) return tag + ' [role=' + role + ']'
  return tag
}

export function setAnnotateMode(ctx: ReporterState, enabled: unknown) {
  ctx.annotateModeEnabled = enabled === true
  if (!ctx.annotateModeEnabled) endInlineEdit(ctx)
  if (ctx.annotateModeEnabled) {
    ensureAnnotateStyles(ctx)
  } else {
    clearAnnotateHover(ctx)
  }
}

export function pingElement(ctx: ReporterState, selector: unknown) {
  if (typeof selector !== 'string' || !selector) return
  let el = null
  try {
    el = ctx.doc.querySelector(selector)
  } catch (error) {}
  if (!el) return
  ensureAnnotateStyles(ctx)
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.add('as-preview-pinged')
  ctx.win.setTimeout(function () {
    el.classList.remove('as-preview-pinged')
  }, 2500)
}

export function flashElement(ctx: ReporterState, selector: unknown) {
  if (typeof selector !== 'string' || !selector) return
  let el = null
  try {
    el = ctx.doc.querySelector(selector)
  } catch (error) {}
  if (!el) return
  ensureAnnotateStyles(ctx)
  el.classList.add('as-preview-flash')
  ctx.win.setTimeout(function () {
    el.classList.add('as-preview-flash-fade')
  }, 100)
  ctx.win.setTimeout(function () {
    el.classList.remove('as-preview-flash')
    el.classList.remove('as-preview-flash-fade')
  }, 1100)
}

export function onAnnotateHover(ctx: ReporterState, event: MouseEvent) {
  if (!ctx.annotateModeEnabled) return
  if (event.altKey) {
    clearAnnotateHover(ctx)
    return
  }
  let target = annotateTargetFrom(
    ctx,
    ctx.primordials.targetGet ? ctx.primordials.targetGet(event) : event.target,
  )
  if (target === ctx.annotateHoverElement) return
  clearAnnotateHover(ctx)
  if (!target || (ctx.previewEdit && ctx.previewEdit.element === target)) return
  ctx.annotateHoverElement = target
  target.classList.add('as-preview-annotate-hover')
  if (inlineEditable(ctx, target))
    target.classList.add('as-preview-annotate-text')
}

export function markOperating(ctx: ReporterState, event: MouseEvent) {
  if (!ctx.previewCapability || !event.altKey || ctx.previewOperating) return
  ctx.previewOperating = true
  ctx.win.setTimeout(() => {
    ctx.previewOperating = false
  }, 0)
}

export function onAnnotateClick(ctx: ReporterState, event: MouseEvent) {
  if (!ctx.annotateModeEnabled) return
  if (ctx.previewCapability && event.altKey) {
    markOperating(ctx, event)
    return
  }
  if (ctx.previewCapability && ctx.previewOperating) return
  let target = annotateTargetFrom(
    ctx,
    ctx.primordials.targetGet ? ctx.primordials.targetGet(event) : event.target,
  )
  if (!target) return
  event.preventDefault()
  event.stopPropagation()
  // The click that ends a drag-selection belongs to that selection, not to
  // an element pick. Both would otherwise open the popover and the anchor
  // kind would depend on which task the browser ran first.
  let selected = ctx.win.getSelection()
  if (selected && !selected.isCollapsed && selected.toString().trim()) return
  let selector = cssPath(ctx, target)
  if (selector === null) return
  let rect = target.getBoundingClientRect()
  reportScreen(ctx)
  send(ctx, {
    kind: 'element-annotate',
    selector,
    label: elementLabel(ctx, target),
    contextText: annotateContextText(ctx, target),
    ...elementTextIdentity(ownText(ctx, target)),
    tagName: target.tagName,
    ...(ctx.previewCapability ? { editable: inlineEditable(ctx, target) } : {}),
    rect: {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    },
  })
  retainPreviewPick(ctx, target)
}

export function retainPreviewPick(ctx: ReporterState, target: Element | Range) {
  if (ctx.previewCapability)
    ctx.previewPick = {
      sequence: ctx.previewSendSequence,
      target,
      endpoints:
        'startContainer' in target
          ? [target.startContainer, target.endContainer]
          : null,
    }
}

export function trackPreviewPick(ctx: ReporterState, sequence: unknown) {
  if (!ctx.previewCapability) return
  if (ctx.previewEdit && ctx.previewEdit.sequence !== sequence)
    endInlineEdit(ctx)
  if (sequence !== null && sequence !== ctx.previewPick?.sequence) return
  ctx.previewTrackedPick = sequence === null ? null : ctx.previewPick
  if (ctx.previewGeometryFrame)
    ctx.win.cancelAnimationFrame(ctx.previewGeometryFrame)
  ctx.previewGeometryFrame = 0
  let previous = ''
  const measure = () => {
    const pick = ctx.previewTrackedPick
    if (!pick) return
    const target = pick.target
    const connected =
      'isConnected' in target
        ? target.isConnected
        : target.startContainer.isConnected &&
          target.endContainer.isConnected &&
          target.startContainer === pick.endpoints![0] &&
          target.endContainer === pick.endpoints![1]
    const box = connected ? target.getBoundingClientRect() : null
    const rect = box
      ? { top: box.top, left: box.left, width: box.width, height: box.height }
      : null
    const signature = JSON.stringify(rect)
    if (signature !== previous) {
      previous = signature
      send(ctx, {
        kind: 'annotation-geometry',
        pickSequence: pick.sequence,
        rect,
      })
    }
    ctx.previewGeometryFrame = ctx.win.requestAnimationFrame(measure)
  }
  measure()
}
