import { textHash } from './text-hash.js'
import type { VerificationAnchor, ReporterState } from './state.js'
import { anchorRoot } from './dom-path.js'

function siblingText(ctx: ReporterState, el: Element | null) {
  return el && el.textContent
    ? el.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)
    : ''
}

export function annotateContextText(ctx: ReporterState, el: Element) {
  let own = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100)
  let before = siblingText(ctx, el.previousElementSibling)
  let after = siblingText(ctx, el.nextElementSibling)
  let parts = [own]
  if (before) parts.push('[before: ' + before + ']')
  if (after) parts.push('[after: ' + after + ']')
  return parts.join(' ').trim()
}

export function findElement(
  ctx: ReporterState,
  anchor: Extract<VerificationAnchor, { kind: 'element' }>,
) {
  if (anchor.ownTextHash === undefined && !anchor.ownText) {
    try {
      return ctx.doc.querySelector(anchor.selector)
    } catch (error) {
      return null
    }
  }
  let peers = anchor.tagName
    ? anchorRoot(ctx).getElementsByTagName(anchor.tagName)
    : anchorRoot(ctx).getElementsByTagName('*')
  let matches = []
  for (let i = 0; i < peers.length; i++) {
    const peer = peers[i]
    if (!peer) continue
    const text = ownText(ctx, peer)
    if (
      anchor.ownTextHash !== undefined
        ? text.length > 16_000 &&
          eligibleElementHash(text) &&
          textHash(text) === anchor.ownTextHash
        : text === anchor.ownText
    )
      matches.push(peer)
  }
  if (matches.length === 0) return null
  if (matches.length === 1) return matches[0] ?? null
  for (let j = 0; j < matches.length; j++) {
    const match = matches[j]
    if (match && annotateContextText(ctx, match) === anchor.contextText)
      return match
  }
  return null
}

export function ownText(ctx: ReporterState, el: Element) {
  return (el.textContent || '').replace(/\s+/g, ' ').trim()
}

// TextEncoder replaces lone surrogates with U+FFFD. Old digests cannot
// distinguish those inputs from a literal replacement character.
function eligibleElementHash(text: string) {
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    if (unit === 0xfffd) return false
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false
  }
  return true
}

export function elementTextIdentity(text: string) {
  const cut =
    text.charCodeAt(15_999) >= 0xd800 &&
    text.charCodeAt(15_999) <= 0xdbff &&
    text.charCodeAt(16_000) >= 0xdc00 &&
    text.charCodeAt(16_000) <= 0xdfff
      ? 15_999
      : 16_000
  return text.length <= 16_000
    ? { ownText: text }
    : { ownTextHash: textHash(text), ownTextExcerpt: text.slice(0, cut) }
}
