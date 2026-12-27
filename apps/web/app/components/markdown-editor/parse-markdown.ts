import type { ListItem, Nodes, PhrasingContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { cjkFriendlyExtension } from 'micromark-extension-cjk-friendly'
import { gfmStrikethroughCjkFriendly } from 'micromark-extension-cjk-friendly-gfm-strikethrough'
import { frontmatter } from 'micromark-extension-frontmatter'
import { gfm } from 'micromark-extension-gfm'
import { Fragment, type Mark, type Node } from 'prosemirror-model'
import { M, N, schema } from './schema'

const syntax = [gfm(), gfmStrikethroughCjkFriendly(), cjkFriendlyExtension()]

const parseTree = (source: string) =>
  fromMarkdown(source, {
    extensions: syntax,
    mdastExtensions: [gfmFromMarkdown()],
  })

const parseDocumentTree = (source: string) =>
  fromMarkdown(source, {
    extensions: [...syntax, frontmatter()],
    mdastExtensions: [gfmFromMarkdown(), frontmatterFromMarkdown()],
  })

const startOf = (node: Nodes) => node.position?.start.offset ?? 0
const endOf = (node: Nodes) => node.position?.end.offset ?? 0

function inlineNodes(
  nodes: readonly PhrasingContent[],
  source: string,
  marks: readonly Mark[] = [],
): Node[] {
  return nodes.flatMap((node): Node[] => {
    const text = source.slice(startOf(node), endOf(node))
    const inside = (children: PhrasingContent[], mark: Mark) =>
      inlineNodes(children, source, mark.addToSet(marks))
    switch (node.type) {
      case 'text':
        return node.value
          .split(/\r?\n/)
          .flatMap((line, index) => [
            ...(index > 0 ? [N.soft.create(null, null, marks)] : []),
            ...(line ? [schema.text(line, marks)] : []),
          ])
      case 'strong':
        return inside(node.children, M.strong.create({ d: text.slice(0, 2) }))
      case 'emphasis':
        return inside(node.children, M.em.create({ d: text[0] }))
      case 'delete':
        return inside(
          node.children,
          M.strike.create({ d: text.startsWith('~~') ? '~~' : '~' }),
        )
      case 'link': {
        const { url: href, title = null, children } = node
        if (text[0] === '[' || text[0] === '<') {
          const form = text[0] === '[' ? 'inline' : 'angle'
          return inside(children, M.link.create({ href, title, form }))
        }
        return bareLink(text, href, marks)
      }
      case 'inlineCode':
        return node.value
          ? [
              schema.text(
                node.value.replace(/\r?\n/g, ' '),
                M.code.create().addToSet(marks),
              ),
            ]
          : []
      case 'break':
        return [
          N.hard.create(
            { src: text.startsWith('\\') ? '\\' : '  ' },
            null,
            marks,
          ),
        ]
      case 'image':
      case 'imageReference':
      case 'linkReference':
      case 'footnoteReference':
      case 'html':
        return [N.chip.create({ src: text }, null, marks)]
    }
  })
}

function bareLink(text: string, target: string, marks: readonly Mark[]) {
  const shown = /^[\x21-\x7e]+/.exec(text)?.[0] ?? text
  const rest = text.slice(shown.length)
  const href = target.slice(0, target.length - encodeURI(rest).length) || shown
  return [
    schema.text(shown, M.link.create({ href, form: 'bare' }).addToSet(marks)),
    ...(rest ? [schema.text(rest, marks)] : []),
  ]
}

const LIST_MARKER = /^([-+*]|(\d{1,9})([.)]))([ \t]+|$)(\[[ xX]\][ \t]+)?/

const PARSED_BLOCK_LIMIT = 4_000
const parsedBlocks = new Map<string, Node | null>()

export function parseBlock(src: string): Node | null {
  const known = parsedBlocks.get(src)
  if (known !== undefined) return known
  if (parsedBlocks.size >= PARSED_BLOCK_LIMIT) parsedBlocks.clear()
  const block = readBlock(src)
  parsedBlocks.set(src, block)
  return block
}

function readBlock(src: string): Node | null {
  const lead = /^[ \t]*/.exec(src)?.[0] ?? ''
  const body = src.slice(lead.length)
  const [node, ...others] = parseTree(body).children
  if (
    !node ||
    others.length > 0 ||
    startOf(node) !== 0 ||
    endOf(node) !== body.length
  )
    return null
  if (node.type === 'paragraph')
    return N.paragraph.create({ src }, inlineNodes(node.children, body))
  if (node.type === 'heading')
    return N.heading.create(
      { src, level: node.depth },
      inlineNodes(node.children, body),
    )
  if (node.type === 'thematicBreak') return N.rule.create({ src })
  if (node.type === 'code') return readCodeBlock(src, body, node.value)
  if (node.type === 'blockquote') {
    const [only, ...more] = node.children
    return only?.type === 'paragraph' && more.length === 0
      ? N.quote.create({ src }, inlineNodes(only.children, body))
      : null
  }
  if (node.type === 'list') {
    const [item, ...more] = node.children
    return item && more.length === 0 ? readItem(src, lead, body, item) : null
  }
  return null
}

function readCodeBlock(src: string, body: string, value: string) {
  const [, fence, info] = /^(`{3,}|~{3,})([^\r\n]*)/.exec(body) ?? []
  if (fence === undefined || info === undefined) return null
  const closed = new RegExp(
    `[\\r\\n] {0,3}${fence[0]}{${fence.length},}[ \\t]*$`,
  )
  if (!closed.test(body)) return null
  return N.codeblock.create(
    { src, info: info.trim(), fence },
    value ? schema.text(value.replace(/\r\n/g, '\n')) : null,
  )
}

function readItem(src: string, lead: string, body: string, item: ListItem) {
  const [first, ...more] = item.children
  const marker = LIST_MARKER.exec(body)
  if (!marker || more.length > 0 || (first && first.type !== 'paragraph'))
    return null
  const [, symbol, number, delimiter, pad] = marker
  const task = typeof item.checked === 'boolean'
  return N.item.create(
    {
      src,
      kind: task ? 'task' : number ? 'ordered' : 'bullet',
      checked: item.checked === true,
      lead,
      marker: number ? delimiter : symbol,
      num: number ? Number(number) : null,
      pad: pad || ' ',
    },
    inlineNodes(first?.children ?? [], body),
  )
}

export function readImage(src: string): { alt: string; path: string } | null {
  const [block] = parseTree(src).children
  const image = block?.type === 'paragraph' ? block.children[0] : undefined
  return image?.type === 'image' && endOf(image) === src.length
    ? { alt: image.alt ?? '', path: decodedPath(image.url) }
    : null
}

function decodedPath(url: string) {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

export function describedImage(src: string, alt: string) {
  const label = alt.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&')
  return `![${label}${src.slice(src.lastIndexOf(']('))}`
}

type Span = { from: number; to: number; kind: string; level?: number }

function flattenItem(
  source: string,
  item: ListItem,
  level: number,
): Span[] | null {
  const at = startOf(item)
  const from = source.lastIndexOf('\n', at - 1) + 1
  if (!/^[ \t]*$/.test(source.slice(from, at))) return null
  const [first, ...rest] = item.children
  const children = first?.type === 'paragraph' ? rest : item.children
  const to =
    first?.type === 'paragraph'
      ? endOf(first)
      : at + (/^\S+/.exec(source.slice(at))?.[0].length ?? 0)
  if (parseBlock(source.slice(from, to))?.type !== N.item) return null
  const spans: Span[] = [{ from, to, kind: 'item', level }]
  for (const child of children) {
    if (child.type !== 'list') return null
    for (const nested of child.children) {
      const inner = flattenItem(source, nested, level + 1)
      if (!inner) return null
      spans.push(...inner)
    }
  }
  return spans
}

const openDetails = (text: string) =>
  (text.match(/<details\b/gi)?.length ?? 0) -
  (text.match(/<\/details>/gi)?.length ?? 0)

function blockSpans(source: string): Span[] {
  const spans: Span[] = []
  const nodes = parseDocumentTree(source).children
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    if (!node) break
    const from = startOf(node)
    if (node.type === 'html') {
      const last = detailsEnd(source, nodes, index)
      const end = nodes[last] ?? node
      spans.push({ from, to: endOf(end), kind: 'html' })
      index = last
    } else if (node.type === 'list') {
      for (const item of node.children)
        spans.push(
          ...(flattenItem(source, item, 0) ?? [
            { from: startOf(item), to: endOf(item), kind: 'list' },
          ]),
        )
    } else spans.push({ from, to: endOf(node), kind: node.type })
  }
  return spans
}

function detailsEnd(source: string, nodes: readonly Nodes[], start: number) {
  let depth = 0
  for (let index = start; index < nodes.length; index++) {
    const node = nodes[index]
    if (node && node.type !== 'code')
      depth += openDetails(source.slice(startOf(node), endOf(node)))
    if (depth <= 0) return index
  }
  return start
}

const RAW_KINDS = new Set(['list', 'yaml', 'html'])

export function parseMarkdown(source: string): Node {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  let at = 0
  const blocks = blockSpans(source).map(({ from, to, kind, level = 0 }, id) => {
    const src = source.slice(from, to)
    const before = source.slice(at, from)
    at = to
    const node = RAW_KINDS.has(kind) ? null : parseBlock(src)
    if (!node) return N.raw.create({ id, src, before, kind, text: src })
    const attrs = { ...node.attrs, id, before }
    return node.type.create(
      node.type === N.item ? { ...attrs, level } : attrs,
      node.content,
    )
  })
  if (blocks.length === 0)
    return N.doc.create({ tail: source, eol }, N.paragraph.create())
  return N.doc.create(
    { tail: source.slice(at), last: blocks.length - 1, eol },
    blocks,
  )
}

export function parsePastedMarkdown(source: string): Fragment {
  const blocks: Node[] = []
  parseMarkdown(source).forEach((node) => {
    blocks.push(
      node.type.create({ ...node.attrs, id: null, before: null }, node.content),
    )
  })
  return Fragment.from(blocks)
}
