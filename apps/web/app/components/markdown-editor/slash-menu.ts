import {
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
} from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import type { Translator } from '~/lib/i18n'
import { applyKind, blockAt, matchingKinds } from './block-kinds'
import { openSelectedSource } from './node-views'
import { N } from './schema'

type SlashMenu = {
  from: number
  query: string
  kinds: ReturnType<typeof matchingKinds>
  at: number
  added: boolean
}

const ADDED_BY_BUTTON = 'slash-menu-button'
const slashMenuKey = new PluginKey<SlashMenu | null>('slash-menu')

export const slashMenuOf = (state: EditorState) =>
  slashMenuKey.getState(state) ?? null

export const SLASH_MENU_ID = 'md-block-menu'
export const optionId = ({ id }: SlashMenu['kinds'][number]) =>
  `${SLASH_MENU_ID}-${id}`

export function cancelSlashMenu(view: EditorView) {
  const menu = slashMenuOf(view.state)
  if (!menu) return
  const tr = view.state.tr.setMeta(slashMenuKey, null)
  view.dispatch(
    menu.added ? tr.delete(menu.from, view.state.selection.from) : tr,
  )
}

export function chooseKind(
  view: EditorView,
  kind: SlashMenu['kinds'][number],
  onPickImages: () => void,
) {
  const menu = slashMenuOf(view.state)
  if (!menu) return
  applyKind(view, kind, menu.from)
  if ('pickImages' in kind) onPickImages()
  else openSelectedSource(view)
}

function readMenu(
  state: EditorState,
  open: SlashMenu | null,
  added: boolean,
  t: Translator['t'],
): SlashMenu | null {
  const { $from, empty } = state.selection
  if (!empty || $from.depth !== 1 || $from.parent.type === N.codeblock)
    return null
  const before = $from.parent.textBetween(0, $from.parentOffset, '\n', '\ufffc')
  const [match, , query] =
    /(?:^|[\s\u3000])([/／])([^\s\u3000/／]*)$/.exec(before) ?? []
  if (match === undefined || query === undefined || (!open && query))
    return null
  const kinds = matchingKinds(query, t)
  if (kinds.length === 0) return null
  return {
    from: $from.pos - query.length - 1,
    query,
    kinds,
    at: open?.query === query ? open.at : 0,
    added: open?.added ?? added,
  }
}

export function slashMenu(t: Translator['t'], onPickImages: () => void) {
  return new Plugin<SlashMenu | null>({
    key: slashMenuKey,
    state: {
      init: () => null,
      apply(tr, open, _previous, state) {
        const change: SlashMenu | null | undefined = tr.getMeta(slashMenuKey)
        if (change !== undefined) return change
        const added = tr.getMeta(ADDED_BY_BUTTON) === true
        return tr.docChanged || open ? readMenu(state, open, added, t) : null
      },
    },
    appendTransaction(transactions, before, state) {
      const left = slashMenuOf(before)
      const movedAway =
        left?.added &&
        !slashMenuOf(state) &&
        transactions.every((tr) => !tr.docChanged)
      return movedAway
        ? state.tr.delete(left.from, left.from + 1 + left.query.length)
        : null
    },
    props: {
      attributes(state): Record<string, string> {
        const kind = slashMenuOf(state)?.kinds[slashMenuOf(state)?.at ?? 0]
        return kind
          ? {
              'aria-haspopup': 'listbox',
              'aria-controls': SLASH_MENU_ID,
              'aria-activedescendant': optionId(kind),
            }
          : {}
      },
      handleKeyDown(view, event) {
        const open = slashMenuOf(view.state)
        if (!open || event.isComposing || event.keyCode === 229) return false
        const move = (by: number) => {
          const at = (open.at + by + open.kinds.length) % open.kinds.length
          view.dispatch(view.state.tr.setMeta(slashMenuKey, { ...open, at }))
          return true
        }
        if (event.key === 'ArrowDown') return move(1)
        if (event.key === 'ArrowUp') return move(-1)
        const kind = open.kinds[open.at]
        const plain = !event.metaKey && !event.ctrlKey
        if (kind && plain && (event.key === 'Enter' || event.key === 'Tab')) {
          chooseKind(view, kind, onPickImages)
          return true
        }
        return false
      },
      handleDOMEvents: {
        blur: (view) => {
          cancelSlashMenu(view)
          return false
        },
      },
    },
  })
}

export function addBlock(view: EditorView) {
  cancelSlashMenu(view)
  const { selection, doc } = view.state
  const pos =
    selection instanceof NodeSelection && selection.$from.depth === 0
      ? selection.from
      : blockAt(selection.$from).pos
  const node = doc.nodeAt(pos)
  if (!node) return
  const tr = view.state.tr
  const empty = node.type === N.paragraph && node.content.size === 0
  const at = empty ? pos : pos + node.nodeSize
  if (!empty) tr.insert(at, N.paragraph.create({ id: node.attrs.id }))
  tr.setSelection(TextSelection.create(tr.doc, at + 1))
  view.dispatch(tr.scrollIntoView())
  view.dispatch(view.state.tr.insertText('/').setMeta(ADDED_BY_BUTTON, true))
  view.focus()
}
