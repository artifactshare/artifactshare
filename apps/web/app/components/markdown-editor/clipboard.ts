import { Fragment, Slice, type Node } from 'prosemirror-model'
import { Selection, TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import {
  richTextFromClipboard,
  richTextToMarkdown,
} from '~/lib/rich-text-markdown'
import { blockAt } from './block-kinds'
import { setLink } from './commands'
import { parseMarkdown, parsePastedMarkdown } from './parse-markdown'
import { N } from './schema'
import { serializeMarkdown } from './serialize-markdown'

const isEmpty = (doc: Node) =>
  doc.childCount === 1 &&
  doc.child(0).type === N.paragraph &&
  doc.child(0).content.size === 0

const inCode = ({ state }: EditorView) =>
  state.selection.$from.parent.type === N.codeblock

function insertMarkdown(view: EditorView, source: string) {
  if (view.isDestroyed || !view.editable) return
  const text = source.replace(/\r\n?/g, '\n')
  const { state } = view
  if (inCode(view)) {
    view.dispatch(state.tr.insertText(text).scrollIntoView())
    return
  }
  if (isEmpty(state.doc)) {
    const doc = parseMarkdown(text)
    const tr = state.tr.replaceWith(0, state.doc.content.size, doc.content)
    for (const [name, value] of Object.entries(doc.attrs))
      tr.setDocAttribute(name, value)
    tr.setSelection(Selection.atEnd(tr.doc))
    view.dispatch(tr.scrollIntoView())
    return
  }
  const blocks = parsePastedMarkdown(text.trimEnd())
  const only = blocks.childCount === 1 ? blocks.firstChild : null
  if (only?.type === N.paragraph) {
    view.dispatch(
      state.tr.replaceSelection(new Slice(only.content, 0, 0)).scrollIntoView(),
    )
    return
  }
  const tr = state.tr.deleteSelection()
  const { node, pos } = blockAt(tr.selection.$from)
  const end = pos + node.nodeSize
  const at = node.content.size > 0 ? end : pos
  tr.replaceWith(at, end, blocks)
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + blocks.size), -1))
  view.dispatch(tr.scrollIntoView())
}

export function pasteInto(
  view: EditorView,
  data: DataTransfer | null,
  onFiles: (files: FileList) => void,
): boolean {
  if (!data) return false
  const html = data.getData('text/html')
  if (html.includes('data-pm-slice')) return false
  const text = data.getData('text/plain')
  const onlyPictures = Array.from(data.files).every((file) =>
    file.type.startsWith('image/'),
  )
  if (data.files.length > 0 && !text.trim() && (onlyPictures || !html)) {
    onFiles(data.files)
    return true
  }
  const { selection } = view.state
  const url = text.trim()
  if (/^https?:\/\/\S+$/.test(url) && !selection.empty && !inCode(view)) {
    view.dispatch(setLink(view.state, selection, url))
    return true
  }
  const rich = inCode(view) ? null : richTextFromClipboard(data)
  if (rich) {
    void richTextToMarkdown(rich).then(
      (markdown) => insertMarkdown(view, markdown),
      () => insertMarkdown(view, text),
    )
    return true
  }
  if (!text) return false
  insertMarkdown(view, text)
  return true
}

export function copiedMarkdown(slice: Slice) {
  const { content } = slice
  return content.childCount === 1 && slice.openStart > 0
    ? content.textBetween(0, content.size, '\n')
    : serializeMarkdown(
        N.doc.create(
          null,
          Fragment.from(
            content.firstChild?.isInline
              ? N.paragraph.create(null, content)
              : content,
          ),
        ),
      ).trimEnd()
}
