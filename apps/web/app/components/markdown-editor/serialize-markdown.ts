import type { Mark, MarkType, Node } from 'prosemirror-model'
import { parseBlock } from './parse-markdown'
import { M, N, hasMark, itemAttrs, type ItemKind } from './schema'

type Piece = { text: string | null; node: Node; marks: readonly Mark[] }

const PUNCTUATION = /[\p{P}\p{S}]/u
const isSpace = (piece: Piece | undefined) =>
  piece?.text != null && /\s/.test(piece.text)
const isBreak = (piece: Piece | undefined) =>
  piece?.text === null && piece.node.type !== N.chip

function inlinePieces(node: Node, trimPunctuation = false): Piece[] {
  const all: Piece[] = []
  node.forEach((child) => {
    if (child.isText)
      for (const text of child.text ?? '')
        all.push({ text, node: child, marks: child.marks })
    else {
      const text = node.type === N.heading && child.type !== N.chip ? ' ' : null
      all.push({ text, node: child, marks: child.marks })
    }
  })
  const pieces = all.filter((piece, index) => {
    if (!isSpace(piece) || hasMark(piece.marks, M.code)) return true
    let left = index
    let right = index
    while (isSpace(all[left])) left--
    while (isSpace(all[right])) right++
    return (
      left >= 0 &&
      right < all.length &&
      !isBreak(all[left]) &&
      !isBreak(all[right])
    )
  })
  while (isBreak(pieces.at(-1))) pieces.pop()
  while (isBreak(pieces[0])) pieces.shift()
  for (const type of [M.link, M.strong, M.em, M.strike])
    trimMarkEdges(pieces, type, trimPunctuation)
  return pieces
}

function trimMarkEdges(
  pieces: Piece[],
  type: MarkType,
  trimPunctuation: boolean,
) {
  const outside = (piece: Piece) =>
    isSpace(piece) ||
    isBreak(piece) ||
    (trimPunctuation &&
      type !== M.link &&
      piece.text !== null &&
      PUNCTUATION.test(piece.text) &&
      !hasMark(piece.marks, M.code))
  const trim = (index: number, neighbour: number) => {
    const piece = pieces[index]
    if (!piece || !hasMark(piece.marks, type) || !outside(piece)) return
    if (hasMark(pieces[neighbour]?.marks ?? [], type)) return
    pieces[index] = {
      ...piece,
      marks: piece.marks.filter((mark) => mark.type !== type),
    }
  }
  for (let index = 0; index < pieces.length; index++) trim(index, index - 1)
  for (let index = pieces.length - 1; index >= 0; index--)
    trim(index, index + 1)
}

function markMeaning({ type, attrs }: Mark) {
  if (attrs.form === 'bare') return ''
  return type === M.link
    ? type.name + JSON.stringify([attrs.href, attrs.title])
    : type.name
}

function pieceMeaning({ text, node, marks }: Piece) {
  const own =
    text ?? (node.type === N.chip ? String(node.attrs.src) : node.type.name)
  return own + marks.map(markMeaning).filter(Boolean).sort().join()
}

const meanings = new WeakMap<Node, string>()

export function blockMeaning(node: Node): string {
  const known = meanings.get(node)
  if (known !== undefined) return known
  const { attrs, type } = node
  const own =
    type === N.heading
      ? [attrs.level]
      : type === N.item
        ? [attrs.kind, attrs.kind === 'task' && attrs.checked]
        : type === N.codeblock
          ? [attrs.info]
          : type === N.raw
            ? [attrs.text]
            : []
  const body =
    type === N.codeblock
      ? node.textContent
      : node.inlineContent
        ? inlinePieces(node).map(pieceMeaning).join('\u0001')
        : ''
  const meaning = JSON.stringify([type.name, own, body])
  meanings.set(node, meaning)
  return meaning
}

function originalBlock(node: Node): Node | null {
  if (node.attrs.src === null) return null
  return node.type === N.raw ? node : parseBlock(node.attrs.src)
}

function isUntouched(node: Node) {
  if (node.type === N.raw) return node.attrs.text === node.attrs.src
  const original = originalBlock(node)
  return original !== null && blockMeaning(original) === blockMeaning(node)
}

const MARK_ORDER = [M.link, M.strong, M.em, M.strike, M.code]

function wrapCode(text: string) {
  let ticks = '`'
  while (text.includes(ticks)) ticks += '`'
  const pad = /^`|`$|^ .* $/.test(text) ? ' ' : ''
  return ticks + pad + text + pad + ticks
}

const linkTarget = (href: string) =>
  !href || /[\s()<>]/.test(href)
    ? `<${href.replace(/[<>]/g, encodeURIComponent)}>`
    : href

function wrapMark({ type, attrs }: Mark, body: string) {
  if (type === M.code) return wrapCode(body)
  if (type !== M.link) return attrs.d + body + attrs.d
  const { href, title, form } = attrs
  if (form === 'bare') return body
  if (form === 'angle' && href.endsWith(body)) return `<${body}>`
  const label = title ? ` "${title.replace(/"/g, '\\"')}"` : ''
  return `[${body}](${linkTarget(href)}${label})`
}

const NEEDS_ESCAPE = /[\\`*_[\]<~&]/

function pieceMarkdown(
  { text, node, marks }: Piece,
  escape: boolean,
  newline: string,
) {
  if (text === null) {
    if (node.type === N.chip) return String(node.attrs.src)
    return (node.type === N.hard ? String(node.attrs.src) : '') + newline
  }
  const literal = marks.some(
    ({ type, attrs }) =>
      type === M.code || (type === M.link && attrs.form !== 'inline'),
  )
  return escape && !literal && NEEDS_ESCAPE.test(text) ? `\\${text}` : text
}

type MarkTrim = 'none' | 'punctuation' | 'all'

function inlineMarkdown(
  node: Node,
  escape: boolean,
  newline: string,
  trim: MarkTrim,
) {
  const pieces = inlinePieces(node, trim !== 'none')
  if (trim === 'all')
    for (const piece of pieces)
      piece.marks = piece.marks.filter(
        ({ type }) => type === M.code || type === M.link,
      )
  const runLength = (start: number, mark: Mark) => {
    let end = start
    while (pieces[end] && mark.isInSet(pieces[end]?.marks ?? [])) end++
    return end - start
  }
  let out = ''
  const open: { mark: Mark; from: number }[] = []
  const close = () => {
    const last = open.pop()
    if (last)
      out = out.slice(0, last.from) + wrapMark(last.mark, out.slice(last.from))
  }
  pieces.forEach((piece, index) => {
    while (open.some(({ mark }) => !mark.isInSet(piece.marks))) close()
    const opening = piece.marks
      .filter((mark) => !open.some((outer) => outer.mark.eq(mark)))
      .sort(
        (a, b) =>
          Number(a.type === M.code) - Number(b.type === M.code) ||
          runLength(index, b) - runLength(index, a) ||
          MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type),
      )
    for (const mark of opening) open.push({ mark, from: out.length })
    out += pieceMarkdown(piece, escape, newline)
  })
  while (open.length > 0) close()
  return out
}

const escapeLineStarts = (text: string) =>
  text
    .replace(/^([ \t]*)([-+*#>=~`|])/gm, '$1\\$2')
    .replace(/^([ \t]*\d+)([.)])/gm, '$1\\$2')

const plainText = (node: Node) =>
  inlinePieces(node)
    .map(({ text, node: child }) => text ?? child.type.name)
    .join('')

function textBlockMarkdown(
  node: Node,
  wrap: (body: string) => string,
  newline: string,
) {
  let written = ''
  for (const trim of ['none', 'punctuation', 'all'] as const)
    for (const [escape, escapeStart] of [
      [false, false],
      [false, true],
      [true, false],
      [true, true],
    ] as const) {
      const body = inlineMarkdown(node, escape, newline, trim)
      written = wrap(escapeStart ? escapeLineStarts(body) : body)
      const back = parseBlock(written)
      if (back?.type !== node.type) continue
      const kept =
        trim === 'none'
          ? blockMeaning(back) === blockMeaning(node)
          : plainText(back) === plainText(node)
      if (kept) return written
    }
  return written
}

function columns(text: string, start = 0) {
  let column = start
  for (const character of text)
    column += character === '\t' ? 4 - (column % 4) : 1
  return column
}

const hasBlankLine = (gap: string | null) =>
  (gap?.match(/\n/g)?.length ?? 0) > 1

type ItemRow = {
  level: number
  lead: string
  mark: string
  pad: string
  num: number | null
  shown: number
  content: number
}
type Row = { node: Node; pos: number; adjacent: boolean; item: ItemRow | null }
type OpenList = {
  content: number
  num: number | null
  shown: number
  kind: ItemKind
  marker: string
}

export function blockRows(doc: Node): Row[] {
  const rows: Row[] = []
  let stack: OpenList[] = []
  doc.forEach((node, pos) => {
    if (node.type === N.paragraph && node.content.size === 0) return
    const previous = rows.at(-1)?.node
    const adjacent =
      previous !== undefined &&
      previous.attrs.id !== null &&
      node.attrs.id === previous.attrs.id + 1
    if (node.type !== N.item) {
      stack = []
      rows.push({ node, pos, adjacent, item: null })
      return
    }
    const item = itemRow(node, stack, adjacent, previous === undefined)
    stack = [
      ...stack.slice(0, item.level),
      {
        content: item.content,
        num: item.num,
        shown: item.shown,
        kind: itemAttrs(node).kind,
        marker: item.mark.at(-1) ?? '-',
      },
    ]
    rows.push({ node, pos, adjacent, item })
  })
  return rows
}

function itemRow(
  node: Node,
  stack: readonly OpenList[],
  adjacent: boolean,
  first: boolean,
): ItemRow {
  const attrs = itemAttrs(node)
  const level = Math.min(attrs.level, stack.length)
  const parent = stack[level - 1]?.content ?? 0
  const sibling = stack[level]
  const list = sibling?.kind === attrs.kind ? sibling : undefined
  const lead = itemLead(attrs.lead, parent, sibling)
  const num =
    attrs.kind === 'ordered' ? itemNumber(attrs, list, adjacent, first) : null
  const mark =
    num === null
      ? bulletMarker(attrs.marker, sibling?.marker)
      : num + orderedMarker(attrs.marker, list?.marker)
  const pad = columns(attrs.pad) > 4 ? ' ' : attrs.pad
  return {
    level,
    lead,
    mark,
    pad,
    num,
    shown: list ? list.shown + 1 : (num ?? 0),
    content: columns(pad, columns(lead) + mark.length),
  }
}

function itemLead(
  lead: string | null,
  parent: number,
  sibling: OpenList | undefined,
) {
  const own = lead === null ? -1 : columns(lead)
  const fits =
    own >= parent && own <= parent + 3 && (!sibling || own < sibling.content)
  return lead !== null && fits ? lead : ' '.repeat(parent)
}

function itemNumber(
  { id, num }: { id: number | null; num: number | null },
  list: OpenList | undefined,
  adjacent: boolean,
  first: boolean,
) {
  const stale =
    num === null ||
    (!list && !adjacent && id !== 0 && !first) ||
    (!list && num !== 1 && first && id !== 0)
  return stale ? (list?.num ?? 0) + 1 : num
}

const bulletMarker = (own: string | null, sibling: string | undefined) =>
  [own, sibling].find((marker) => marker && /[-+*]/.test(marker)) ?? '-'
const orderedMarker = (own: string | null, list: string | undefined) =>
  own && /[.)]/.test(own) ? own : (list ?? '.')

function itemMarkdown(node: Node, row: ItemRow, eol: string) {
  const attrs = itemAttrs(node)
  if (attrs.src !== null && isUntouched(node)) {
    const sameNumber = attrs.kind !== 'ordered' || row.num === attrs.num
    if (sameNumber && row.lead === attrs.lead) return attrs.src
    if (sameNumber)
      return attrs.src
        .replace(/^[ \t]*/, '')
        .split(/\r?\n/)
        .map((line, index) =>
          index === 0
            ? row.lead + line
            : ' '.repeat(row.content) + line.trimStart(),
        )
        .join(eol)
  }
  const box = attrs.kind === 'task' ? `[${attrs.checked ? 'x' : ' '}] ` : ''
  if (node.content.size === 0) return row.lead + `${row.mark} ${box}`.trimEnd()
  const newline = eol + ' '.repeat(row.content - columns(row.lead))
  const body = textBlockMarkdown(
    node,
    (text) => row.mark + row.pad + box + text,
    newline,
  )
  return row.lead + body.split(eol).join(eol + row.lead)
}

function codeMarkdown(node: Node, eol: string) {
  const { textContent } = node
  let fence = String(node.attrs.fence)
  while (new RegExp(`^ {0,3}${fence}`, 'm').test(textContent)) fence += fence[0]
  const body = textContent ? textContent.split('\n').join(eol) + eol : ''
  return fence + node.attrs.info + eol + body + fence
}

function rowMarkdown({ node, item }: Row, eol: string): string {
  if (item) return itemMarkdown(node, item, eol)
  if (node.type === N.raw) return node.attrs.text
  if (isUntouched(node)) return node.attrs.src
  switch (node.type) {
    case N.rule:
      return '---'
    case N.codeblock:
      return codeMarkdown(node, eol)
    case N.heading:
      return textBlockMarkdown(
        node,
        (body) => `${'#'.repeat(node.attrs.level)} ${body}`.trimEnd(),
        ' ',
      )
    case N.quote:
      return textBlockMarkdown(
        node,
        (body) =>
          body
            .split(eol)
            .map((line) => `> ${line}`)
            .join(eol),
        eol,
      )
    default:
      return textBlockMarkdown(node, (body) => body, eol)
  }
}

function looseLists(rows: readonly Row[]) {
  const loose = new Set<number>()
  let start = 0
  const starts = rows.map((row, index) => {
    if (!row.item || !rows[index - 1]?.item) start = index
    if (index > start && row.adjacent && hasBlankLine(row.node.attrs.before))
      loose.add(start)
    return start
  })
  return rows.map((_, index) => loose.has(starts[index] ?? 0))
}

const keepsType = ({ node }: Row) => originalBlock(node)?.type === node.type

export function serializeMarkdown(doc: Node): string {
  const { eol, tail, last } = doc.attrs
  const rows = blockRows(doc)
  const finalRow = rows.at(-1)
  if (!finalRow) return last === null ? tail : ''
  const loose = looseLists(rows)
  let out = ''
  rows.forEach((row, index) => {
    const previous = rows[index - 1]
    const { id, before } = row.node.attrs
    if (!previous) out += id === 0 ? before : ''
    else if (
      row.adjacent &&
      (hasBlankLine(before) || (keepsType(row) && keepsType(previous)))
    )
      out += before
    else out += previous.item && row.item && !loose[index] ? eol : eol + eol
    out += rowMarkdown(row, eol)
  })
  const endsAsBefore = last !== null && finalRow.node.attrs.id === last
  return out + (endsAsBefore ? tail : eol)
}
