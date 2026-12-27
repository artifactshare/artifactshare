import {
  baseKeymap,
  chainCommands,
  exitCode,
  splitBlockAs,
  toggleMark,
} from 'prosemirror-commands'
import { redo, undo } from 'prosemirror-history'
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
} from 'prosemirror-inputrules'
import { keymap } from 'prosemirror-keymap'
import type { MarkType, Node, NodeType } from 'prosemirror-model'
import {
  NodeSelection,
  TextSelection,
  type Command,
  type EditorState,
} from 'prosemirror-state'
import { blockAt, turnInto } from './block-kinds'
import { M, N, itemAttrs, schema, type Attrs, type ItemKind } from './schema'

const isCode = (state: EditorState) =>
  state.selection.$from.parent.type === N.codeblock

function stepOut(state: EditorState, node: Node, pos: number) {
  const { level } = itemAttrs(node)
  return node.type === N.item && level > 0
    ? state.tr.setNodeMarkup(pos, null, {
        ...node.attrs,
        level: level - 1,
        lead: null,
        num: null,
      })
    : turnInto(state.tr, pos, N.paragraph)
}

const splitBlock: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if ($from.depth !== 1) return false
  const { node, pos } = blockAt($from)
  if (empty && node.content.size === 0 && node.type !== N.paragraph) {
    dispatch?.(stepOut(state, node, pos))
    return true
  }
  const atEnd = $from.parentOffset === $from.parent.content.size
  return splitBlockAs((block) => {
    if (block.type === N.item)
      return {
        type: N.item,
        attrs: {
          ...block.attrs,
          checked: false,
          num: null,
          ...(atEnd ? { src: null } : {}),
        },
      }
    if (block.type === N.quote || (block.type === N.heading && !atEnd))
      return { type: block.type, attrs: block.attrs }
    return { type: N.paragraph, attrs: { id: block.attrs.id } }
  })(state, dispatch)
}

const newCodeLine: Command = (state, dispatch) => {
  if (!isCode(state)) return false
  const { $from } = state.selection
  const text = $from.parent.textContent
  if ($from.parentOffset !== text.length || !text.endsWith('\n')) {
    dispatch?.(state.tr.insertText('\n').scrollIntoView())
    return true
  }
  const after = $from.after() - 1
  const tr = state.tr
    .delete($from.pos - 1, $from.pos)
    .insert(after, N.paragraph.create())
  dispatch?.(
    tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView(),
  )
  return true
}

const plainAtStart: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.depth !== 1 || $from.parentOffset > 0) return false
  const { node, pos } = blockAt($from)
  if (node.type === N.paragraph) return false
  dispatch?.(stepOut(state, node, pos))
  return true
}

export function canIndent(state: EditorState, by: 1 | -1) {
  const { $from } = state.selection
  if ($from.depth !== 1 || $from.node(1).type !== N.item) return false
  const { level } = itemAttrs($from.node(1))
  if (by < 0) return level > 0
  const index = $from.index(0)
  const before = index > 0 ? state.doc.child(index - 1) : null
  return before?.type === N.item && itemAttrs(before).level >= level
}

export const indentItems =
  (by: 1 | -1): Command =>
  (state, dispatch) => {
    if (!canIndent(state, by)) return false
    const { $from, $to } = state.selection
    const top = itemAttrs($from.node(1)).level
    const tr = state.tr
    let pos = $from.before(1)
    for (let index = $from.index(0); index < state.doc.childCount; index++) {
      const node = state.doc.child(index)
      const selected = pos <= $to.pos
      const { level } = itemAttrs(node)
      if (node.type !== N.item || (!selected && level <= top)) break
      tr.setNodeMarkup(pos, null, {
        ...node.attrs,
        level: Math.max(0, level + by),
        lead: null,
        ...(selected ? { num: null } : {}),
      })
      pos += node.nodeSize
    }
    dispatch?.(tr)
    return true
  }

const keepFocusInList: Command = (state) =>
  state.selection.$from.node(1)?.type === N.item

const indentCode: Command = (state, dispatch) => {
  if (!isCode(state)) return false
  dispatch?.(state.tr.insertText('  '))
  return true
}

const moveBlock =
  (by: 1 | -1): Command =>
  (state, dispatch) => {
    const { selection, doc } = state
    const index = selection.$from.index(0)
    const neighbour = doc.maybeChild(index + by)
    if (!neighbour) return true
    const at = selection.$from.posAtIndex(index, 0)
    const node = doc.child(index)
    const to = by < 0 ? at - neighbour.nodeSize : at + neighbour.nodeSize
    const tr = state.tr.delete(at, at + node.nodeSize).insert(to, node)
    const shift = to - at
    tr.setSelection(
      selection instanceof NodeSelection
        ? NodeSelection.create(tr.doc, to)
        : TextSelection.create(
            tr.doc,
            selection.from + shift,
            Math.min(selection.to + shift, to + node.nodeSize - 1),
          ),
    )
    dispatch?.(tr.scrollIntoView())
    return true
  }

const lineBreak: Command = (state, dispatch) => {
  if (state.selection.$from.parent.type === N.heading) return true
  dispatch?.(state.tr.replaceSelectionWith(N.hard.create()).scrollIntoView())
  return true
}

const selectAllText: Command = (state, dispatch) => {
  const { doc } = state
  if (!doc.firstChild?.isTextblock || !doc.lastChild?.isTextblock) return false
  dispatch?.(
    state.tr.setSelection(TextSelection.create(doc, 1, doc.content.size - 1)),
  )
  return true
}

const toggleTask: Command = (state, dispatch) => {
  const { $from } = state.selection
  if ($from.depth !== 1) return false
  const { node, pos } = blockAt($from)
  if (node.type !== N.item || itemAttrs(node).kind !== 'task') return false
  dispatch?.(
    state.tr.setNodeMarkup(pos, null, {
      ...node.attrs,
      checked: !itemAttrs(node).checked,
    }),
  )
  return true
}

const leaveToForm: Command = () => true

export const editorKeys = [
  keymap({
    'Mod-Enter': leaveToForm,
    'Ctrl-Enter': leaveToForm,
    Enter: chainCommands(newCodeLine, splitBlock),
    'Alt-Enter': toggleTask,
    'Shift-Enter': chainCommands(exitCode, lineBreak),
    Backspace: plainAtStart,
    Tab: chainCommands(indentItems(1), indentCode, keepFocusInList),
    'Shift-Tab': indentItems(-1),
    'Mod-a': selectAllText,
    'Mod-b': toggleMark(M.strong),
    'Mod-i': toggleMark(M.em),
    'Mod-e': toggleMark(M.code),
    'Mod-Shift-x': toggleMark(M.strike),
    'Alt-ArrowUp': moveBlock(-1),
    'Alt-ArrowDown': moveBlock(1),
    'Mod-z': undo,
    'Mod-Shift-z': redo,
    'Mod-y': redo,
  }),
  keymap(baseKeymap),
]

function blockRule(
  pattern: RegExp,
  type: NodeType,
  attrs: (match: RegExpMatchArray) => Attrs = () => ({}),
) {
  return new InputRule(pattern, (state, match, from, to) => {
    const { node, pos } = blockAt(state.doc.resolve(from))
    if (node.type === type && type !== N.item) return null
    if (![N.paragraph, N.item, N.heading].includes(node.type)) return null
    return turnInto(state.tr.delete(from, to), pos, type, attrs(match))
  })
}

const listItem =
  (kind: ItemKind, attrs: (match: RegExpMatchArray) => Attrs) =>
  (match: RegExpMatchArray) => ({ kind, ...attrs(match) })

function markRule(pattern: RegExp, type: MarkType) {
  return new InputRule(pattern, (state, match, from, to) => {
    const [, lead = '', text = ''] = match
    const marks = state.storedMarks ?? state.selection.$from.marks()
    return state.tr
      .replaceWith(
        from + lead.length,
        to,
        schema.text(text, type.create().addToSet(marks)),
      )
      .removeStoredMark(type)
  })
}

export const typedMarkdown = inputRules({
  rules: [
    blockRule(/^(#{1,6})[ \u3000]$/, N.heading, ([, hashes = '']) => ({
      level: hashes.length,
    })),
    blockRule(
      /^\[([ x]?)\][ \u3000]$/,
      N.item,
      listItem('task', ([, checked]) => ({ checked: checked === 'x' })),
    ),
    blockRule(
      /^([-+*])[ \u3000]$/,
      N.item,
      listItem('bullet', ([, marker]) => ({ marker })),
    ),
    blockRule(
      /^(\d{1,9})([.)])[ \u3000]$/,
      N.item,
      listItem('ordered', ([, number, marker]) => ({
        num: Number(number),
        marker,
      })),
    ),
    blockRule(/^>[ \u3000]$/, N.quote),
    textblockTypeInputRule(/^```$/, N.codeblock),
    new InputRule(/^---$/, (state, _match, from) => {
      const { node, pos } = blockAt(state.doc.resolve(from))
      if (node.type !== N.paragraph) return null
      const tr = state.tr.replaceWith(pos, pos + node.nodeSize, [
        N.rule.create(),
        N.paragraph.create(),
      ])
      return tr.setSelection(TextSelection.create(tr.doc, pos + 2))
    }),
    markRule(/(^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, M.strong),
    markRule(/(^|[^*])\*([^*\s](?:[^*]*[^*\s])?)\*$/, M.em),
    markRule(/(^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, M.strike),
    markRule(/(^|[^`])`([^`]+)`$/, M.code),
    new InputRule(
      /\[([^\]]+)\]\((https?:[^)\s]+)\)$/,
      (state, [, text = '', href], from, to) =>
        state.tr.replaceWith(
          from,
          to,
          schema.text(text, [M.link.create({ href })]),
        ),
    ),
  ],
})

export function linkRange(state: EditorState) {
  const { $from, from, to, empty } = state.selection
  if ($from.depth !== 1 || isCode(state)) return null
  if (!empty) {
    const link = M.link.isInSet($from.nodeAfter?.marks ?? [])
    return { from, to, href: String(link?.attrs.href ?? '') }
  }
  const link = M.link.isInSet($from.marks())
  if (!link) return null
  const range = { from, to, href: String(link.attrs.href) }
  $from.parent.forEach((node, offset) => {
    const start = $from.start() + offset
    if (
      link.isInSet(node.marks) &&
      start <= from &&
      start + node.nodeSize >= from
    )
      Object.assign(range, { from: start, to: start + node.nodeSize })
  })
  return range
}

export function linkTarget(typed: string) {
  const href = typed.trim()
  if (!href || /^[/#.]/.test(href)) return href
  const target = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(href)
    ? href
    : `https://${href}`
  const spacedHost = /^https?:\/\/[^/?#]*\s/i.test(target)
  return !spacedHost && URL.canParse(target) ? target : null
}

export function setLink(
  state: EditorState,
  { from, to }: { from: number; to: number },
  target: string,
) {
  const tr = state.tr.removeMark(from, to, M.link)
  if (!target) return tr
  return tr.addMark(from, to, M.link.create({ href: target }))
}
