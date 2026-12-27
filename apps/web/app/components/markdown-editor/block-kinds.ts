import { TextSelection, NodeSelection } from 'prosemirror-state'
import type { EditorState, Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import {
  CheckSquareIcon,
  CodeBlockIcon,
  ImageIcon,
  ListBulletsIcon,
  ListNumbersIcon,
  MinusIcon,
  QuotesIcon,
  TableIcon,
  TextHOneIcon,
  TextHThreeIcon,
  TextHTwoIcon,
  TextTIcon,
  type Icon,
} from '@phosphor-icons/react'
import type { Node, NodeType, ResolvedPos } from 'prosemirror-model'
import type { TKey, Translator } from '~/lib/i18n'
import { N, itemAttrs, schema, sourceOf, type Attrs } from './schema'

type BlockKind = {
  id: string
  label: TKey
  words: TKey
  icon: Icon
  hint?: string
} & (
  | { turn: NodeType; attrs?: Attrs }
  | { insert: () => Node }
  | { pickImages: true }
)

const EMPTY_TABLE = '|  |  |\n| --- | --- |\n|  |  |'

const BLOCK_KINDS: readonly BlockKind[] = [
  {
    id: 'text',
    label: 'editor.kind.text',
    words: 'editor.words.text',
    icon: TextTIcon,
    turn: N.paragraph,
  },
  {
    id: 'heading-1',
    label: 'editor.kind.heading1',
    words: 'editor.words.heading',
    icon: TextHOneIcon,
    hint: '#',
    turn: N.heading,
    attrs: { level: 1 },
  },
  {
    id: 'heading-2',
    label: 'editor.kind.heading2',
    words: 'editor.words.heading',
    icon: TextHTwoIcon,
    hint: '##',
    turn: N.heading,
    attrs: { level: 2 },
  },
  {
    id: 'heading-3',
    label: 'editor.kind.heading3',
    words: 'editor.words.heading',
    icon: TextHThreeIcon,
    hint: '###',
    turn: N.heading,
    attrs: { level: 3 },
  },
  {
    id: 'bullet',
    label: 'editor.kind.bullet',
    words: 'editor.words.bullet',
    icon: ListBulletsIcon,
    hint: '-',
    turn: N.item,
    attrs: { kind: 'bullet' },
  },
  {
    id: 'ordered',
    label: 'editor.kind.ordered',
    words: 'editor.words.ordered',
    icon: ListNumbersIcon,
    hint: '1.',
    turn: N.item,
    attrs: { kind: 'ordered' },
  },
  {
    id: 'task',
    label: 'editor.kind.task',
    words: 'editor.words.task',
    icon: CheckSquareIcon,
    hint: '[]',
    turn: N.item,
    attrs: { kind: 'task' },
  },
  {
    id: 'image',
    label: 'editor.kind.image',
    words: 'editor.words.image',
    icon: ImageIcon,
    pickImages: true,
  },
  {
    id: 'table',
    label: 'editor.kind.table',
    words: 'editor.words.table',
    icon: TableIcon,
    insert: () => N.raw.create({ kind: 'table', text: EMPTY_TABLE }),
  },
  {
    id: 'quote',
    label: 'editor.kind.quote',
    words: 'editor.words.quote',
    icon: QuotesIcon,
    hint: '>',
    turn: N.quote,
  },
  {
    id: 'code',
    label: 'editor.kind.code',
    words: 'editor.words.code',
    icon: CodeBlockIcon,
    hint: '```',
    turn: N.codeblock,
  },
  {
    id: 'divider',
    label: 'editor.kind.divider',
    words: 'editor.words.divider',
    icon: MinusIcon,
    hint: '---',
    insert: () => N.rule.create(),
  },
]

export function matchingKinds(query: string, t: Translator['t']) {
  const wanted = searchable(query)
  return BLOCK_KINDS.filter(({ label, words }) =>
    searchable(`${t(label)} ${t(words)}`).includes(wanted),
  )
}

const searchable = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/\s/g, '')

export function blockAt($pos: ResolvedPos) {
  return { node: $pos.node(1), pos: $pos.before(1) }
}

export function turnInto(
  tr: Transaction,
  pos: number,
  type: NodeType,
  attrs: Attrs = {},
) {
  const node = tr.doc.nodeAt(pos)
  if (!node) return tr
  if (type === N.codeblock) {
    const text = node.textContent
    tr.replaceWith(
      pos,
      pos + node.nodeSize,
      type.create(sourceOf(node), text ? schema.text(text) : null),
    )
    return tr.setSelection(TextSelection.create(tr.doc, pos + 1 + text.length))
  }
  const level = node.type === N.item ? itemAttrs(node).level : 0
  return tr.setNodeMarkup(pos, type, {
    ...sourceOf(node),
    ...(type === N.item ? { level } : {}),
    ...attrs,
  })
}

export function applyKind(view: EditorView, kind: BlockKind, from: number) {
  const { state } = view
  const tr = state.tr.delete(from, state.selection.from)
  if ('turn' in kind)
    turnInto(tr, blockAt(tr.selection.$from).pos, kind.turn, kind.attrs)
  else if ('insert' in kind) insertBlock(tr, kind.insert())
  view.dispatch(tr.scrollIntoView())
  view.focus()
}

function insertBlock(tr: Transaction, block: Node) {
  const { node, pos } = blockAt(tr.selection.$from)
  const end = pos + node.nodeSize
  const at = node.content.size > 0 ? end : pos
  tr.replaceWith(at, end, block)
  const after = at + block.nodeSize
  if (!tr.doc.nodeAt(after)) tr.insert(after, N.paragraph.create())
  tr.setSelection(
    block.type === N.raw
      ? NodeSelection.create(tr.doc, at)
      : TextSelection.near(tr.doc.resolve(after + 1)),
  )
}

export function insertImages(state: EditorState, paths: readonly string[]) {
  const { $to } = state.selection
  const lines = paths.map((path) =>
    N.paragraph.create(null, N.chip.create({ src: `![](${path})` })),
  )
  const tr = state.tr
  const start = $to.depth > 0 ? $to.before(1) : $to.pos
  const node = tr.doc.nodeAt(start)
  const end = start + (node?.nodeSize ?? 0)
  const empty = node?.type === N.paragraph && node.content.size === 0
  const at = empty ? start : end
  tr.replaceWith(at, end, lines)
  const after = lines.reduce((sum, line) => sum + line.nodeSize, at)
  if (tr.doc.nodeAt(after)?.type !== N.paragraph)
    tr.insert(after, N.paragraph.create())
  return tr
    .setSelection(TextSelection.create(tr.doc, after + 1))
    .scrollIntoView()
}
