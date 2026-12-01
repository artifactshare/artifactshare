import { anchorIgnoreAttribute, highlightStyleId } from './anchor-engine.js'
import type { TextAnchorEngine } from './anchor-engine.js'
import {
  commentLabel,
  ensureCommentStyles,
  highlightPalette,
  isDarkBackground,
  isDarkBackgroundForSvgText,
  refreshTextPaints,
  textPaintCss,
} from './comment-style.js'
import type {
  CommentHighlight,
  ResolvedHighlight,
  ReporterState,
  VerificationAnchor,
} from './state.js'
import { svgTextRange, wrapSvgRange } from './svg-overlay.js'
import {
  takeBadge,
  badgeStyleForHighlight,
  isBadgeAnchorVisible,
  positionBadges,
  schedulePositionBadges,
} from './badges.js'
import { createTextAnchorEngine } from './anchor-engine.js'
import { anchorRoot } from './dom-path.js'
import { findElement } from './element-identity.js'
import { send } from './send.js'
import { previewScreen, reportScreen } from './screen.js'
import type { AnchorResolution, AnchorVerdict } from '../reporter-protocol.js'
import { liveCommentLocation } from './live-location.js'

export function clearMarks(ctx: ReporterState, preserveBadges = false) {
  for (let i = 0; i < ctx.badges.length; i++) {
    let entry = ctx.badges[i]
    if (!entry) continue
    if (preserveBadges)
      ctx.reusableBadges.set(entry.badge.dataset.threadId!, entry.badge)
    else entry.badge.remove()
  }
  ctx.badges = []
  ctx.paintedAnchors = []
  if (typeof ctx.win.CSS !== 'undefined' && ctx.win.CSS.highlights) {
    ctx.highlightNames.forEach(function (name) {
      ctx.win.CSS.highlights.delete(name)
    })
  }
  ctx.highlightNames = []
  ctx.textPaints = []
  let svgOverlays = ctx.doc.querySelectorAll<SVGElement>(
    '.ash-comment-highlight-svg',
  )
  for (let s = 0; s < svgOverlays.length; s++) svgOverlays[s]?.remove()
  if (!preserveBadges) ctx.svgActiveThreads = {}
  ctx.appliedHighlightKey = ''
  let style = ctx.doc.getElementById(highlightStyleId())
  if (style)
    style.textContent =
      '.ash-comment-highlight-badge::after{content:attr(data-count);}'
}

function paintIntact(
  ctx: ReporterState,
  highlightsById: Map<string, ResolvedHighlight>,
) {
  let style = ctx.doc.getElementById(highlightStyleId())
  if (
    ctx.paintedAnchors.length &&
    (!style || !style.isConnected || style.textContent !== textPaintCss(ctx))
  )
    return false
  if (typeof ctx.win.CSS !== 'undefined' && ctx.win.CSS.highlights) {
    for (let i = 0; i < ctx.textPaints.length; i++) {
      let paint = ctx.textPaints[i]
      if (!paint) continue
      if (
        ctx.win.CSS.highlights.get(paint.name) !== paint.highlight ||
        paint.highlight.size !== paint.ranges.length
      )
        return false
      for (let j = 0; j < paint.ranges.length; j++) {
        let range = paint.ranges[j]
        if (!range || !paint.highlight.has(range)) return false
      }
    }
  }
  for (let i = 0; i < ctx.badges.length; i++) {
    let entry = ctx.badges[i]
    if (!entry) continue
    if (
      !highlightsById.has(entry.highlight.threadId) ||
      !entry.badge.isConnected
    )
      return false
    if (entry.overlays) {
      let overlays = entry.overlays
      let keys = ctx.primordials.objectKeys(overlays)
      for (let j = 0; j < keys.length; j++) {
        let key = keys[j]
        if (key === undefined) continue
        let shape = overlays[key]
        if (shape && !shape.isConnected) return false
      }
    }
  }
  return ctx.paintedAnchors.every(function (entry) {
    let next = highlightsById.get(entry.highlight.threadId)
    if (!next || next.ranges.length !== entry.ranges.length) return false
    for (let i = 0; i < entry.ranges.length; i++) {
      let range = entry.ranges[i]
      let current = next.ranges[i]
      if (
        !range ||
        !current ||
        range.startContainer !== current.startContainer ||
        range.startOffset !== current.startOffset ||
        range.endContainer !== current.endContainer ||
        range.endOffset !== current.endOffset
      )
        return false
    }
    if (entry.groups.length) {
      let groups = svgTextRange(ctx, entry.ranges)
      if (groups.length !== entry.groups.length) return false
      for (let i = 0; i < groups.length; i++) {
        let group = groups[i]
        let previous = entry.groups[i]
        if (
          !group ||
          !previous ||
          group.text !== previous.text ||
          group.start !== previous.start ||
          group.end !== previous.end
        )
          return false
      }
    }
    return true
  })
}

function wrapRange(
  ctx: ReporterState,
  highlight: CommentHighlight,
  ranges: Range[],
  covered: boolean | null,
) {
  let firstRange = ranges[0]
  if (!firstRange) return
  let groups =
    !covered && ctx.doc.querySelector('svg text')
      ? svgTextRange(ctx, ranges)
      : []
  ctx.paintedAnchors.push({
    highlight: highlight,
    ranges: ranges,
    groups: groups,
  })
  if (covered) return
  let svgWrapped = wrapSvgRange(ctx, highlight, groups)
  ensureCommentStyles(ctx)
  let name = 'ash-comment-' + ctx.highlightNames.length
  let palette = highlightPalette(
    isDarkBackground(ctx, firstRange.startContainer.parentElement),
    highlight.status === 'resolved',
  )
  if (
    typeof ctx.win.CSS !== 'undefined' &&
    ctx.win.CSS.highlights &&
    typeof ctx.win.Highlight !== 'undefined'
  ) {
    let paint = new ctx.win.Highlight(...ranges)
    ctx.win.CSS.highlights.set(name, paint)
    ctx.highlightNames.push(name)
    ctx.textPaints.push({
      name: name,
      highlight: paint,
      ranges: ranges,
      threadId: highlight.threadId,
      palette: palette,
      active: highlight.target,
      target: highlight.target,
    })
    refreshTextPaints(ctx)
  }
  if (svgWrapped) return
  let badge = takeBadge(ctx, highlight)
  badge.setAttribute(anchorIgnoreAttribute(), '')
  badge.type = 'button'
  badge.className = 'ash-comment-highlight-badge'
  badge.setAttribute('aria-label', commentLabel(ctx, highlight))
  badge.dataset.threadId = highlight.threadId
  badge.dataset.count = String(highlight.count || 1)
  badge.style.cssText = badgeStyleForHighlight(
    ctx,
    highlight,
    isDarkBackground(ctx, firstRange.startContainer.parentElement),
  )
  ctx.badges.push({
    badge: badge,
    highlight: highlight,
    measure: function () {
      let rects: DOMRect[] = []
      let lastElement = null
      ranges.forEach(function (range) {
        let current = Array.from(range.getClientRects())
        if (current.length) {
          rects.push(...current)
          lastElement = range.startContainer.parentElement
        }
      })
      return isBadgeAnchorVisible(ctx, lastElement) ? rects : []
    },
  })
}

function missingState(ctx: ReporterState, id: string, checking: number[]) {
  if (!ctx.checkingDeadlines[id]) ctx.checkingDeadlines[id] = Date.now() + 3000
  let deadline = ctx.checkingDeadlines[id]
  if (Date.now() < deadline) {
    checking.push(deadline)
    return 'checking'
  }
  return 'needs-check'
}

export function scheduleChecking(ctx: ReporterState, retryDelay = 0) {
  if (ctx.checkingTimer) ctx.win.clearTimeout(ctx.checkingTimer)
  if (ctx.previewEdit) {
    ctx.checkingTimer = undefined
    return
  }
  let deadlines = ctx.checkingHighlights.concat(ctx.checkingAnchors)
  if (!deadlines.length) {
    ctx.checkingTimer = undefined
    return
  }
  ctx.checkingTimer = ctx.win.setTimeout(
    function () {
      ctx.checkingTimer = undefined
      let completed = false
      try {
        let engine = createTextAnchorEngine(anchorRoot(ctx))
        try {
          applyHighlights(ctx, ctx.pendingHighlights, engine)
        } finally {
          verifyAnchors(ctx, ctx.pendingAnchors, engine)
        }
        completed = true
      } finally {
        scheduleChecking(
          ctx,
          completed ? 0 : Math.min(1000, Math.max(1, retryDelay * 2)),
        )
      }
    },
    Math.max(1, retryDelay, Math.min.apply(null, deadlines) - Date.now()),
  )
}

export function applyHighlights(
  ctx: ReporterState,
  list: CommentHighlight[],
  engine?: TextAnchorEngine,
) {
  ctx.anchorSnapshotGeneration++
  if (ctx.locationScoped && ctx.displayedPath !== liveCommentLocation(ctx))
    list = []
  ctx.pendingHighlights = Array.isArray(list) ? list : []
  if (ctx.previewEdit) return
  if (!ctx.pendingHighlights.length) {
    ctx.checkingHighlights = []
    ctx.lastResolutionSignature = ''
    scheduleChecking(ctx)
    clearMarks(ctx)
    return
  }
  let checking: number[] = []
  let forcePaint = !!engine
  engine = engine || createTextAnchorEngine(anchorRoot(ctx))
  ctx.measuredText = engine.text
  let results: AnchorResolution[] = []
  let resolvedHighlights = ctx.pendingHighlights.map(function (highlight) {
    let resolved = engine.resolve(highlight)
    return {
      highlight: resolved ? { ...highlight, ...resolved } : highlight,
      resolved: resolved,
      ranges: resolved
        ? engine.ranges(resolved.textStart, resolved.textEnd)
        : [],
    }
  })
  let highlightsById = new Map(
    resolvedHighlights.map(function (entry) {
      return [entry.highlight.threadId, entry]
    }),
  )
  let paintKey = JSON.stringify(
    resolvedHighlights
      .map(function (entry) {
        let palettes = entry.ranges.map(function (range) {
          let element = range.startContainer.parentElement!
          let svgText =
            element.closest('svg text') &&
            element.closest('text,tspan,textPath')
          return [
            isDarkBackground(ctx, element),
            svgText ? isDarkBackgroundForSvgText(ctx, svgText) : null,
          ]
        })
        return [
          entry.highlight.threadId,
          entry.highlight.status,
          entry.highlight.target,
          palettes,
          entry.resolved && entry.resolved.textStart,
          entry.resolved && entry.resolved.textEnd,
        ] as const
      })
      .sort(function (left, right) {
        return left[0].localeCompare(right[0])
      }),
  )
  let repaint =
    forcePaint ||
    ctx.appliedHighlightKey !== paintKey ||
    !paintIntact(ctx, highlightsById)
  if (repaint) clearMarks(ctx, true)
  else {
    ctx.paintedAnchors.forEach(function (entry) {
      entry.highlight = highlightsById.get(entry.highlight.threadId)!.highlight
    })
    ctx.badges.forEach(function (entry) {
      let highlight = highlightsById.get(entry.highlight.threadId)!.highlight
      entry.highlight = highlight
      if (entry.badge.dataset.threadId !== highlight.threadId)
        entry.badge.dataset.threadId = highlight.threadId
      let count = String(highlight.count || 1),
        label = commentLabel(ctx, highlight)
      if (entry.badge.dataset.count !== count) entry.badge.dataset.count = count
      if (entry.badge.getAttribute('aria-label') !== label)
        entry.badge.setAttribute('aria-label', label)
    })
  }
  resolvedHighlights.forEach(function (entry) {
    let highlight = entry.highlight,
      resolved = entry.resolved
    let covered = false
    if (resolved && highlight.status === 'resolved') {
      for (let i = 0; i < resolvedHighlights.length; i++) {
        let other = resolvedHighlights[i]
        if (!other) continue
        if (
          other.highlight.status !== 'resolved' &&
          other.resolved &&
          resolved.textStart < other.resolved.textEnd &&
          other.resolved.textStart < resolved.textEnd
        ) {
          covered = true
          break
        }
      }
    }
    if (resolved) {
      delete ctx.checkingDeadlines[highlight.threadId]
      if (repaint) wrapRange(ctx, entry.highlight, entry.ranges, covered)
    }
    results.push({
      threadId: highlight.threadId,
      state: resolved
        ? 'attached'
        : missingState(ctx, highlight.threadId, checking),
      textStart: resolved ? resolved.textStart : null,
      textEnd: resolved ? resolved.textEnd : null,
      textHash: resolved ? engine.hash : null,
    })
  })
  ctx.reusableBadges.forEach(function (badge) {
    badge.remove()
  })
  ctx.reusableBadges.clear()
  ctx.appliedHighlightKey = paintKey
  positionBadges(ctx)
  // The token is fixed for this installation. Keep it out of serialization:
  // authored code can replace JSON.stringify and prototype toJSON methods.
  let signature = JSON.stringify([
    ctx.displayedVersionId,
    ctx.displayedPath,
    results.map(function (result) {
      return [result.threadId, result.state, result.textStart, result.textEnd]
    }),
  ])
  if (signature !== ctx.lastResolutionSignature)
    for (let offset = 0; offset < results.length; offset += 100) {
      send(ctx, {
        kind: 'anchor-resolutions',
        token: ctx.documentToken,
        versionId: ctx.displayedVersionId,
        targetPath: ctx.displayedPath,
        generation: ++ctx.resolutionGeneration,
        results: results.slice(offset, offset + 100),
      })
    }
  ctx.lastResolutionSignature = signature
  ctx.checkingHighlights = checking
  scheduleChecking(ctx)
  completePendingScroll(ctx)
}

function completePendingScroll(ctx: ReporterState) {
  let id = ctx.pendingScrollThreadId
  if (!id) return
  let targeted = ctx.pendingHighlights.some(function (highlight) {
    return highlight.threadId === id && highlight.target
  })
  if (!targeted) {
    ctx.pendingScrollThreadId = null
    return
  }
  if (
    ctx.paintedAnchors.some(function (entry) {
      return entry.highlight.threadId === id
    })
  )
    scrollToThread(ctx, id)
}

export function verifyAnchors(
  ctx: ReporterState,
  anchors: VerificationAnchor[],
  engine?: TextAnchorEngine,
) {
  ctx.anchorSnapshotGeneration++
  ctx.pendingAnchors = anchors || []
  if (ctx.previewEdit) return
  if (!ctx.pendingAnchors.length) {
    ctx.checkingAnchors = []
    scheduleChecking(ctx)
    return
  }
  let checking: number[] = []
  let verdicts: AnchorVerdict[] = []
  let screen = ctx.previewCapability ? previewScreen(ctx) : null
  if (screen !== null) reportScreen(ctx)
  if (!engine) {
    for (let i = 0; i < ctx.pendingAnchors.length; i++) {
      if (ctx.pendingAnchors[i]?.kind === 'text') {
        engine = createTextAnchorEngine(anchorRoot(ctx))
        break
      }
    }
  }
  for (let i = 0; i < ctx.pendingAnchors.length; i++) {
    let anchor = ctx.pendingAnchors[i]
    if (!anchor) continue
    if (
      screen !== null &&
      (typeof anchor.screen === 'string' ? anchor.screen : '') !== screen
    ) {
      delete ctx.checkingDeadlines[anchor.thread]
      verdicts.push({
        thread: anchor.thread,
        attached: false,
        position_state: 'other-screen',
      })
      continue
    }
    let attached = false
    if (anchor.kind === 'element') {
      attached = findElement(ctx, anchor) !== null
    } else if (anchor.kind === 'text') {
      attached = engine!.resolve(anchor) !== null
    }
    if (attached) delete ctx.checkingDeadlines[anchor.thread]
    verdicts.push({
      thread: anchor.thread,
      attached: attached,
      position_state: attached
        ? 'attached'
        : missingState(ctx, anchor.thread, checking),
    })
  }
  if (ctx.pendingVerificationId !== null)
    send(ctx, {
      kind: 'anchor-verdicts',
      verificationId: ctx.pendingVerificationId,
      generation: ++ctx.resolutionGeneration,
      verdicts: verdicts,
    })
  ctx.checkingAnchors = checking
  scheduleChecking(ctx)
}

function invalidateChangedPaint(ctx: ReporterState, engine: TextAnchorEngine) {
  ctx.paintedAnchors = ctx.paintedAnchors.filter(function (entry) {
    let first = entry.ranges[0]
    let last = entry.ranges[entry.ranges.length - 1]
    if (
      !first ||
      !last ||
      engine.paintedText(first, last) ===
        engine.normalizedQuote(entry.highlight)
    )
      return true
    ctx.appliedHighlightKey = ''
    let id = entry.highlight.threadId
    ctx.textPaints = ctx.textPaints.filter(function (paint) {
      if (paint.threadId !== id) return true
      if (typeof ctx.win.CSS !== 'undefined' && ctx.win.CSS.highlights)
        ctx.win.CSS.highlights.delete(paint.name)
      return false
    })
    ctx.badges = ctx.badges.filter(function (badgeEntry) {
      if (badgeEntry.badge.dataset.threadId !== id) return true
      badgeEntry.badge.remove()
      return false
    })
    ctx.doc
      .querySelectorAll<SVGElement>('.ash-comment-highlight-svg')
      .forEach(function (shape) {
        if (shape.dataset.threadId === id) shape.remove()
      })
    return false
  })
}

export function rebuildAfterMutations(ctx: ReporterState) {
  let hasText = ctx.pendingHighlights.length > 0
  for (let i = 0; !hasText && i < ctx.pendingAnchors.length; i++) {
    if (ctx.pendingAnchors[i]?.kind === 'text') hasText = true
  }
  if (!hasText) {
    verifyAnchors(ctx, ctx.pendingAnchors)
    return
  }
  let engine = createTextAnchorEngine(anchorRoot(ctx))
  if (engine.text === ctx.measuredText) {
    // Ranges are live DOM objects: rebuild even for equal-value node replacement.
    ctx.win.clearTimeout(ctx.resolveTimer)
    ctx.resolveStartedAt = 0
    try {
      applyHighlights(ctx, ctx.pendingHighlights, engine)
    } finally {
      verifyAnchors(ctx, ctx.pendingAnchors, engine)
    }
  } else {
    invalidateChangedPaint(ctx, engine)
    ctx.win.clearTimeout(ctx.resolveTimer)
    if (!ctx.resolveStartedAt) ctx.resolveStartedAt = Date.now()
    let snapshotGeneration = ctx.anchorSnapshotGeneration
    ctx.resolveTimer = ctx.win.setTimeout(
      function () {
        ctx.resolveStartedAt = 0
        if (snapshotGeneration !== ctx.anchorSnapshotGeneration)
          engine = createTextAnchorEngine(anchorRoot(ctx))
        try {
          applyHighlights(ctx, ctx.pendingHighlights, engine)
        } finally {
          verifyAnchors(ctx, ctx.pendingAnchors, engine)
        }
      },
      Math.min(300, Math.max(0, 1000 - (Date.now() - ctx.resolveStartedAt))),
    )
  }
}

export function scrollToThread(ctx: ReporterState, id: string) {
  let painted = ctx.paintedAnchors.find(function (entry) {
    return entry.highlight.threadId === id
  })
  let range = painted ? painted.ranges[0] : undefined
  ctx.pendingScrollThreadId = range ? null : id
  if (range) {
    let start = range.startContainer
    let target =
      start.nodeType === 1 ? (start as HTMLElement) : start.parentElement
    if (target) {
      target.scrollIntoView({
        block: 'center',
        inline: 'nearest',
        behavior: 'instant',
      })
      for (
        let ancestor: HTMLElement | null = target;
        ancestor && ancestor !== ctx.doc.scrollingElement;
        ancestor = ancestor.parentElement
      ) {
        let style = ctx.win.getComputedStyle(ancestor)
        let scrollX =
          /(auto|scroll|hidden|overlay)/.test(style.overflowX) &&
          ancestor.scrollWidth > ancestor.clientWidth
        let scrollY =
          /(auto|scroll|hidden|overlay)/.test(style.overflowY) &&
          ancestor.scrollHeight > ancestor.clientHeight
        if (!scrollX && !scrollY) continue
        let rect = range.getClientRects()[0]
        if (!rect) return
        let box = ancestor.getBoundingClientRect()
        let scaleX = ancestor.offsetWidth ? box.width / ancestor.offsetWidth : 1
        let scaleY = ancestor.offsetHeight
          ? box.height / ancestor.offsetHeight
          : 1
        if (!scaleX || !scaleY) continue
        let left = box.left + ancestor.clientLeft * scaleX
        let top = box.top + ancestor.clientTop * scaleY
        let width = ancestor.clientWidth * scaleX
        let height = ancestor.clientHeight * scaleY
        let dx =
          rect.left < left || rect.width > width
            ? rect.left - left
            : Math.max(0, rect.right - left - width)
        ancestor.scrollBy({
          left: scrollX ? dx / scaleX : 0,
          top: scrollY
            ? (rect.top + rect.height / 2 - top - height / 2) / scaleY
            : 0,
          behavior: 'instant',
        })
      }
      let visible = range.getClientRects()[0]
      if (visible) {
        let viewportWidth = ctx.doc.documentElement.clientWidth
        ctx.win.scrollBy({
          left:
            visible.left < 0 || visible.width > viewportWidth
              ? visible.left
              : Math.max(0, visible.right - viewportWidth),
          top:
            visible.top +
            visible.height / 2 -
            ctx.doc.documentElement.clientHeight / 2,
          behavior: 'instant',
        })
      }
      schedulePositionBadges(ctx)
    }
    return
  }
  let element = ctx.doc.querySelector(
    '.ash-comment-highlight[data-thread-id="' +
      ctx.win.CSS.escape(id) +
      '"], .ash-comment-highlight-badge[data-thread-id="' +
      ctx.win.CSS.escape(id) +
      '"], .ash-comment-highlight-svg[data-thread-id="' +
      ctx.win.CSS.escape(id) +
      '"]',
  )
  if (element) element.scrollIntoView({ block: 'center', behavior: 'smooth' })
}
