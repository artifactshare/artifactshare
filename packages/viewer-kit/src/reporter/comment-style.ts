import { anchorIgnoreAttribute, highlightStyleId } from './anchor-engine.js'
import type {
  CommentHighlight,
  HighlightPalette,
  ReporterState,
} from './state.js'

export function ensureCommentStyles(ctx: ReporterState) {
  if (ctx.doc.getElementById(highlightStyleId())) return
  let style = ctx.doc.createElement('style')
  style.setAttribute(anchorIgnoreAttribute(), '')
  style.id = highlightStyleId()
  style.textContent =
    '.ash-comment-highlight-badge::after{content:attr(data-count);}'
  ctx.doc.head.appendChild(style)
}

export function ensureAnnotateStyles(ctx: ReporterState) {
  if (ctx.doc.getElementById('as-preview-annotate-style')) return
  let style = ctx.doc.createElement('style')
  style.setAttribute(anchorIgnoreAttribute(), '')
  style.id = 'as-preview-annotate-style'
  style.textContent =
    '.as-preview-annotate-hover{outline:2px solid #6366f1 !important;outline-offset:2px;}' +
    '.as-preview-pinged{outline:2px solid #6366f1 !important;outline-offset:2px;background-color:rgba(99,102,241,0.12) !important;transition:background-color 0.4s ease;}' +
    '.as-preview-flash{background-color:rgba(34,197,94,0.35) !important;transition:background-color 1s ease;}' +
    '.as-preview-flash-fade{background-color:transparent !important;}' +
    '.as-preview-annotate-text{cursor:text !important;}' +
    '.as-preview-editing{outline:2px dashed #6366f1 !important;outline-offset:2px;background-color:rgba(99,102,241,0.08) !important;cursor:text;}'
  ctx.doc.head.appendChild(style)
}

export function setCommentLabels(
  ctx: ReporterState,
  labels: Record<string, unknown> | null | undefined,
) {
  if (!labels || typeof labels !== 'object') return
  if (typeof labels.openOne === 'string')
    ctx.commentLabels.openOne = labels.openOne
  if (typeof labels.openOther === 'string')
    ctx.commentLabels.openOther = labels.openOther
  if (typeof labels.resolvedOne === 'string')
    ctx.commentLabels.resolvedOne = labels.resolvedOne
  if (typeof labels.resolvedOther === 'string')
    ctx.commentLabels.resolvedOther = labels.resolvedOther
}

export function commentLabel(ctx: ReporterState, highlight: CommentHighlight) {
  let count = highlight.count || 1
  let template =
    highlight.status === 'resolved'
      ? count === 1
        ? ctx.commentLabels.resolvedOne
        : ctx.commentLabels.resolvedOther
      : count === 1
        ? ctx.commentLabels.openOne
        : ctx.commentLabels.openOther
  let label = template.replace(/\{n\}/g, String(count))
  return highlight.quotedText ? label + ': ' + highlight.quotedText : label
}

function groupFloat(match: RegExpMatchArray, group: number) {
  const value = match[group]
  return value === undefined ? Number.NaN : parseFloat(value)
}

function parseRgbColor(
  ctx: ReporterState,
  value: string,
): [number, number, number, number] | null {
  if (!value || value === 'transparent') return null
  let match = value.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/,
  )
  if (!match) return null
  return [
    groupFloat(match, 1),
    groupFloat(match, 2),
    groupFloat(match, 3),
    match[4] === undefined ? 1 : parseFloat(match[4]),
  ]
}

function rgbToLuminance(ctx: ReporterState, r: number, g: number, b: number) {
  return 0.2126 * (r / 255) + 0.7152 * (g / 255) + 0.0722 * (b / 255)
}

function parseColorValue(
  ctx: ReporterState,
  value: string,
):
  | { type: 'none' }
  | { type: 'rgb'; r: number; g: number; b: number; a: number }
  | { type: 'luminance'; value: number; a: number } {
  if (!value || value === 'transparent') return { type: 'none' }
  let rgb = parseRgbColor(ctx, value)
  if (rgb) {
    return { type: 'rgb', r: rgb[0], g: rgb[1], b: rgb[2], a: rgb[3] }
  }
  let modernMatch = value.match(
    /^oklch\(\s*([\d.]+)(%?)[^/)]*(?:\/\s*([\d.]+)(%?))?/,
  )
  if (modernMatch) {
    let lightness = groupFloat(modernMatch, 1)
    if (modernMatch[2] === '%') lightness = lightness / 100
    let oklchAlpha =
      modernMatch[3] === undefined ? 1 : parseFloat(modernMatch[3])
    if (modernMatch[4] === '%') oklchAlpha = oklchAlpha / 100
    return { type: 'luminance', value: lightness, a: oklchAlpha }
  }
  modernMatch = value.match(/^lab\(\s*([\d.]+)(%?)[^/)]*(?:\/\s*([\d.]+)(%?))?/)
  if (modernMatch) {
    let labLightness = groupFloat(modernMatch, 1)
    if (modernMatch[2] === '%') labLightness = labLightness / 100
    else labLightness = labLightness / 100
    let labAlpha = modernMatch[3] === undefined ? 1 : parseFloat(modernMatch[3])
    if (modernMatch[4] === '%') labAlpha = labAlpha / 100
    return { type: 'luminance', value: labLightness, a: labAlpha }
  }
  modernMatch = value.match(
    /^color\(\s*(?:display-p3|srgb)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)[^/)]*(?:\/\s*([\d.]+)(%?))?/,
  )
  if (modernMatch) {
    let colorAlpha =
      modernMatch[4] === undefined ? 1 : parseFloat(modernMatch[4])
    if (modernMatch[5] === '%') colorAlpha = colorAlpha / 100
    return {
      type: 'luminance',
      value:
        0.2126 * groupFloat(modernMatch, 1) +
        0.7152 * groupFloat(modernMatch, 2) +
        0.0722 * groupFloat(modernMatch, 3),
      a: colorAlpha,
    }
  }
  return { type: 'none' }
}

function resolveBackgroundRgb(
  ctx: ReporterState,
  el: Element | null,
): [number, number, number] {
  while (el) {
    let parsed = parseColorValue(
      ctx,
      ctx.win.getComputedStyle(el).backgroundColor,
    )
    if (parsed.type === 'none') {
      el = el.parentElement
      continue
    }
    if (parsed.type === 'luminance') {
      if (parsed.a === 0) {
        el = el.parentElement
        continue
      }
      let gray = parsed.value * 255
      if (parsed.a < 1) {
        let ancestorRgb = resolveBackgroundRgb(ctx, el.parentElement)
        let lumAlpha = parsed.a
        return [
          gray * lumAlpha + ancestorRgb[0] * (1 - lumAlpha),
          gray * lumAlpha + ancestorRgb[1] * (1 - lumAlpha),
          gray * lumAlpha + ancestorRgb[2] * (1 - lumAlpha),
        ]
      }
      return [gray, gray, gray]
    }
    if (parsed.type === 'rgb') {
      if (parsed.a === 0) {
        el = el.parentElement
        continue
      }
      if (parsed.a < 1) {
        let ancestorRgb = resolveBackgroundRgb(ctx, el.parentElement)
        let alpha = parsed.a
        return [
          parsed.r * alpha + ancestorRgb[0] * (1 - alpha),
          parsed.g * alpha + ancestorRgb[1] * (1 - alpha),
          parsed.b * alpha + ancestorRgb[2] * (1 - alpha),
        ]
      }
      return [parsed.r, parsed.g, parsed.b]
    }
  }
  return [255, 255, 255]
}

function resolvedLuminance(ctx: ReporterState, element: Element | null) {
  function resolveFrom(el: Element | null): number | null {
    while (el) {
      let parsed = parseColorValue(
        ctx,
        ctx.win.getComputedStyle(el).backgroundColor,
      )
      if (parsed.type === 'none') {
        el = el.parentElement
        continue
      }
      if (parsed.type === 'luminance') {
        if (parsed.a === 0) {
          el = el.parentElement
          continue
        }
        if (parsed.a < 1) {
          let ancestor = resolveFrom(el.parentElement)
          let ancestorLum = ancestor !== null ? ancestor : 1
          return parsed.value * parsed.a + ancestorLum * (1 - parsed.a)
        }
        return parsed.value
      }
      if (parsed.type === 'rgb') {
        if (parsed.a === 0) {
          el = el.parentElement
          continue
        }
        if (parsed.a < 1) {
          let ancestorRgb = resolveBackgroundRgb(ctx, el.parentElement)
          let alpha = parsed.a
          return rgbToLuminance(
            ctx,
            parsed.r * alpha + ancestorRgb[0] * (1 - alpha),
            parsed.g * alpha + ancestorRgb[1] * (1 - alpha),
            parsed.b * alpha + ancestorRgb[2] * (1 - alpha),
          )
        }
        return rgbToLuminance(ctx, parsed.r, parsed.g, parsed.b)
      }
    }
    return null
  }
  let result = resolveFrom(element)
  return result !== null ? result : 1
}

export function isDarkBackground(ctx: ReporterState, element: Element | null) {
  return resolvedLuminance(ctx, element) < 0.5
}

export function isDarkBackgroundForSvgText(ctx: ReporterState, text: Element) {
  if (!text) return isDarkBackground(ctx, ctx.doc.body)
  let fill = ctx.win.getComputedStyle(text).fill
  let parsed = parseColorValue(ctx, fill)
  if (parsed.type === 'rgb' && parsed.a > 0)
    return rgbToLuminance(ctx, parsed.r, parsed.g, parsed.b) >= 0.5
  if (parsed.type === 'luminance' && parsed.a > 0) return parsed.value >= 0.5
  return isDarkBackground(ctx, text)
}

export function textPaintCss(ctx: ReporterState) {
  return (
    '.ash-comment-highlight-badge::after{content:attr(data-count);}' +
    ctx.textPaints
      .map(function (paint) {
        return (
          '::highlight(' +
          paint.name +
          '){background-color:' +
          paint.palette.markBg +
          ';text-decoration:underline;text-decoration-color:' +
          (paint.active ? paint.palette.outline : paint.palette.markUnderline) +
          ';text-decoration-thickness:' +
          (paint.active ? '3px' : '2px') +
          ';}'
        )
      })
      .join('')
  )
}

export function refreshTextPaints(ctx: ReporterState) {
  let style = ctx.doc.getElementById(highlightStyleId())
  if (!style) return
  let css = textPaintCss(ctx)
  if (style.textContent !== css) style.textContent = css
}

export function setSvgHighlightState(
  ctx: ReporterState,
  threadId: string,
  active: boolean,
) {
  ctx.textPaints.forEach(function (paint) {
    if (paint.threadId === threadId) paint.active = active || paint.target
  })
  refreshTextPaints(ctx)
  let overlays = ctx.doc.querySelectorAll<SVGElement>(
    '.ash-comment-highlight-svg[data-thread-id="' +
      ctx.win.CSS.escape(threadId) +
      '"]',
  )
  for (let i = 0; i < overlays.length; i++) {
    let overlay = overlays[i]
    if (!overlay) continue
    let palette = overlay.dataset.palette
    if (!palette) continue
    let parts = palette.split('|')
    let normalFill = parts[0]
    let outline = parts[1]
    if (!normalFill || !outline) continue
    let target = overlay.dataset.target === 'true'
    let state = active || target ? 'active' : 'normal'
    let applied = ctx.svgOverlayStyles.get(overlay)
    if (overlay.dataset.state !== state) overlay.dataset.state = state
    if (
      applied &&
      applied.state === state &&
      overlay.getAttribute('style') === applied.style
    )
      continue
    if (active || target) {
      overlay.style.fill = normalFill
      overlay.style.stroke = outline
      overlay.style.strokeWidth = '2'
      overlay.style.vectorEffect = 'non-scaling-stroke'
    } else {
      overlay.style.fill = normalFill
      overlay.style.stroke = 'none'
      overlay.style.strokeWidth = '0'
    }
    ctx.svgOverlayStyles.set(overlay, {
      state: state,
      style: overlay.getAttribute('style'),
    })
  }
}

export function highlightPalette(
  isDark: boolean,
  resolved: boolean,
): HighlightPalette {
  if (isDark) {
    if (resolved) {
      return {
        markBg: 'rgba(134,197,165,.14)',
        markUnderline: 'rgba(134,197,165,.75)',
        outline: '#86c5a5',
        badgeBorder: 'rgba(134,197,165,.75)',
        badgeText: '#86c5a5',
        badgeBg: '#1f2937',
        badgeTargetBorder: '#86c5a5',
        badgeTargetText: '#fff',
        badgeTargetBg: '#86c5a5',
      }
    }
    return {
      markBg: 'rgba(96,165,250,.16)',
      markUnderline: 'rgba(96,165,250,.85)',
      outline: '#60a5fa',
      badgeBorder: 'rgba(96,165,250,.85)',
      badgeText: '#60a5fa',
      badgeBg: '#1f2937',
      badgeTargetBorder: '#60a5fa',
      badgeTargetText: '#fff',
      badgeTargetBg: '#60a5fa',
    }
  }
  if (resolved) {
    return {
      markBg: 'rgba(68,131,97,.12)',
      markUnderline: 'rgba(68,131,97,.58)',
      outline: '#448361',
      badgeBorder: 'rgba(68,131,97,.36)',
      badgeText: '#448361',
      badgeBg: '#fff',
      badgeTargetBorder: '#448361',
      badgeTargetText: '#fff',
      badgeTargetBg: '#448361',
    }
  }
  return {
    markBg: 'rgba(37,99,235,.16)',
    markUnderline: 'rgba(37,99,235,.72)',
    outline: '#2383e2',
    badgeBorder: 'rgba(35,131,226,.44)',
    badgeText: '#2383e2',
    badgeBg: '#fff',
    badgeTargetBorder: '#2383e2',
    badgeTargetText: '#fff',
    badgeTargetBg: '#2383e2',
  }
}
