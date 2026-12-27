import { renderMarkdownBody } from '@artifactshare/viewer-kit/markdown-renderer'
import type { Node } from 'prosemirror-model'
import {
  NodeSelection,
  Plugin,
  Selection,
  TextSelection,
  type EditorState,
} from 'prosemirror-state'
import {
  Decoration,
  DecorationSet,
  type EditorView,
  type NodeView,
  type NodeViewConstructor,
  type ViewMutationRecord,
} from 'prosemirror-view'
import type { Translator } from '~/lib/i18n'
import type { PastedImage } from '~/lib/pasted-images'
import { describedImage, readImage } from './parse-markdown'
import { N, itemAttrs } from './schema'
import { blockRows } from './serialize-markdown'

type T = Translator['t']
type GetPos = () => number | undefined

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  attributes: Record<string, string> = {},
  ...children: (globalThis.Node | string)[]
): HTMLElementTagNameMap[Tag] {
  const made = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes))
    made.setAttribute(name, value)
  made.replaceChildren(...children)
  return made
}

const outsideContent =
  (content: HTMLElement) => (mutation: ViewMutationRecord) =>
    mutation.type !== 'selection' && !content.contains(mutation.target)

function setAttributes(
  view: EditorView,
  getPos: GetPos,
  attrs: Record<string, unknown>,
) {
  const pos = getPos()
  const node = pos === undefined ? null : view.state.doc.nodeAt(pos)
  if (pos === undefined || !node || !view.editable) return
  view.dispatch(
    view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, ...attrs }),
  )
}

function itemView(t: T): NodeViewConstructor {
  return (first, view, getPos, decorations) => {
    const mark = element('span', {
      class: 'md-mark',
      contenteditable: 'false',
    })
    const contentDOM = element('div', { class: 'md-item-body' })
    const dom = element('div', { class: 'md-item' }, mark, contentDOM)
    const box = element('button', {
      type: 'button',
      role: 'checkbox',
      tabindex: '-1',
      'aria-keyshortcuts': 'Alt+Enter',
    })
    let shown: Node = first
    box.addEventListener('mousedown', (event) => event.preventDefault())
    box.addEventListener('click', () =>
      setAttributes(view, getPos, { checked: !itemAttrs(shown).checked }),
    )
    const update: NonNullable<NodeView['update']> = (node, around) => {
      if (node.type !== N.item) return false
      shown = node
      const { kind, checked } = itemAttrs(node)
      dom.dataset.kind = kind
      dom.toggleAttribute('data-checked', kind === 'task' && checked)
      const number = around.find((each) => each.spec.number)?.spec.number
      if (kind === 'task') {
        box.setAttribute('aria-checked', String(checked))
        box.setAttribute('aria-label', node.textContent || t('editor.taskDone'))
        if (!box.isConnected) mark.replaceChildren(box)
      } else mark.textContent = kind === 'ordered' ? `${number ?? 1}.` : ''
      return true
    }
    update(first, decorations, DecorationSet.empty)
    return {
      dom,
      contentDOM,
      update,
      ignoreMutation: outsideContent(contentDOM),
      stopEvent: (event) => event.target === box,
    }
  }
}

function codeView(t: T): NodeViewConstructor {
  return (first, view, getPos) => {
    const language = element('input', {
      'aria-label': t('editor.codeLanguage'),
      placeholder: t('editor.codeLanguage'),
      spellcheck: 'false',
      autocapitalize: 'off',
    })
    language.value = first.attrs.info
    language.addEventListener('input', () =>
      setAttributes(view, getPos, {
        info: language.value.trim().replaceAll('`', ''),
      }),
    )
    language.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      event.preventDefault()
      if (!event.metaKey && !event.ctrlKey) view.focus()
    })
    const contentDOM = element('code', { spellcheck: 'false' })
    const bar = element(
      'div',
      { class: 'md-code-toolbar', contenteditable: 'false' },
      language,
    )
    return {
      dom: element(
        'div',
        { class: 'md-code-block' },
        bar,
        element('pre', {}, contentDOM),
      ),
      contentDOM,
      update: (node) => {
        if (node.type !== N.codeblock) return false
        if (document.activeElement !== language)
          language.value = node.attrs.info
        return true
      },
      ignoreMutation: outsideContent(contentDOM),
      stopEvent: (event) => event.target === language,
    }
  }
}

const SOURCE_ONLY = new Set(['yaml', 'definition', 'footnoteDefinition'])

function rawPreview(kind: string, text: string) {
  const preview = element('div', { class: 'md-raw-preview' })
  const rendered = SOURCE_ONLY.has(kind)
    ? null
    : new DOMParser().parseFromString(renderMarkdownBody(text), 'text/html')
  for (const embed of rendered?.querySelectorAll('img, iframe') ?? [])
    embed.replaceWith(
      element(
        'span',
        { class: 'md-chip' },
        embed.getAttribute('alt') || embed.getAttribute('src') || '',
      ),
    )
  if (rendered?.body.textContent?.trim())
    preview.replaceChildren(...rendered.body.childNodes)
  else if (rendered?.querySelector('table'))
    preview.replaceChildren(...rendered.body.childNodes)
  else preview.replaceChildren(element('pre', {}, text))
  return preview
}

function rawView(t: T): NodeViewConstructor {
  return (first, view, getPos) => {
    let node = first
    let field: HTMLTextAreaElement | null = null
    const dom = element('div', { class: 'md-raw' })
    const edit = element(
      'button',
      { type: 'button', class: 'md-raw-edit', tabindex: '-1' },
      t('editor.editMarkdown'),
    )
    const draw = () => {
      field = null
      dom.replaceChildren(rawPreview(node.attrs.kind, node.attrs.text), edit)
    }
    const close = () => {
      const pos = getPos()
      draw()
      if (node.attrs.text.trim() || pos === undefined) return
      view.dispatch(
        view.state.tr.replaceWith(
          pos,
          pos + node.nodeSize,
          N.paragraph.create(),
        ),
      )
    }
    const open = (cell: ReturnType<typeof clickedCell>) => {
      const pos = getPos()
      if (field || pos === undefined || !view.editable) return
      const height = dom.offsetHeight
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)),
      )
      const editing = element('textarea', {
        'aria-label': t('editor.editMarkdown'),
        spellcheck: 'false',
      })
      field = editing
      editing.value = node.attrs.text
      editing.addEventListener('input', () =>
        setAttributes(view, getPos, {
          text: editing.value.replace(/^\n+|\s+$/g, ''),
        }),
      )
      editing.addEventListener('blur', close)
      editing.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab') return
        event.preventDefault()
        leaveSource(view, event.shiftKey)
      })
      editing.style.minHeight = `${height}px`
      dom.replaceChildren(editing)
      editing.focus({ preventScroll: true })
      if (node.attrs.kind !== 'table') return
      const caret = cellOffset(node.attrs.text, cell.row, cell.column)
      editing.setSelectionRange(caret, caret)
    }
    dom.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest('summary'))
        return
      event.preventDefault()
      open(clickedCell(event.target))
    })
    draw()
    return {
      dom,
      update: (next) => {
        if (next.type !== N.raw) return false
        const changed = next.attrs.text !== node.attrs.text
        node = next
        if (changed && !field) draw()
        return true
      },
      ignoreMutation: () => true,
      stopEvent: (event) => field !== null || event.type === 'mousedown',
    }
  }
}

export function leaveSource(view: EditorView, backwards: boolean) {
  const { selection, doc, tr } = view.state
  const { from, to } = selection
  if (!(selection instanceof NodeSelection)) return
  if (!backwards && to >= doc.content.size) tr.insert(to, N.paragraph.create())
  const near = tr.doc.resolve(backwards ? from : to)
  view.dispatch(
    tr.setSelection(Selection.near(near, backwards ? -1 : 1)).scrollIntoView(),
  )
  view.focus()
}

function cellOffset(text: string, row: number, column: number) {
  const line = row === 0 ? 0 : row + 1
  const lines = text.split('\n')
  const start = lines
    .slice(0, line)
    .reduce((sum, each) => sum + each.length + 1, 0)
  const own = lines[line] ?? ''
  const bars = Array.from(own.matchAll(/(?<!\\)\|/g), ({ index }) => index)
  if (!/^\s*\|/.test(own)) bars.unshift(-1)
  const from = (bars[column] ?? own.length) + 1
  const cell = own.slice(from, bars[column + 1])
  return start + from + (cell.trim() ? cell.trimEnd().length : 1)
}

function clickedCell(target: EventTarget | null) {
  const cell = target instanceof Element ? target.closest('td, th') : null
  if (!(cell instanceof HTMLTableCellElement)) return { row: 0, column: 0 }
  const row = cell.closest('tr')
  return { row: row?.rowIndex ?? 0, column: cell.cellIndex }
}

export function openSelectedSource(view: EditorView) {
  const { selection } = view.state
  if (!(selection instanceof NodeSelection)) return false
  const dom = view.nodeDOM(selection.from)
  if (!(dom instanceof HTMLElement)) return false
  const target =
    selection.node.type === N.raw
      ? dom.querySelector('button')
      : dom.querySelector('input')
  target?.focus()
  target?.click()
  return target !== null
}

function chipView(
  t: T,
  imageAt: (path: string) => PastedImage | undefined,
): NodeViewConstructor {
  return (first, view, getPos) => {
    let node = first
    const image = readImage(first.attrs.src)
    const file = image ? imageAt(image.path)?.file : undefined
    if (!image || !file)
      return {
        dom: element(
          'span',
          { class: 'md-chip', title: first.attrs.src },
          image ? image.alt || image.path : first.attrs.src,
        ),
      }
    const url = URL.createObjectURL(file)
    const picture = element('img', { src: url, alt: '', draggable: 'false' })
    picture.addEventListener('load', () => {
      if (view.hasFocus()) view.dispatch(view.state.tr.scrollIntoView())
    })
    const name = image.path.replace(/^images\//, '')
    const description = element('input', {
      'aria-label': t('upload.image.describe', { name }),
      placeholder: t('editor.imageDescription'),
    })
    description.value = image.alt
    description.addEventListener('input', () =>
      setAttributes(view, getPos, {
        src: describedImage(node.attrs.src, description.value),
      }),
    )
    description.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      event.preventDefault()
      const pos = getPos()
      if (pos === undefined || event.metaKey || event.ctrlKey) return
      const after = view.state.doc.resolve(pos).after(1)
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.near(view.state.doc.resolve(after)))
          .scrollIntoView(),
      )
      view.focus()
    })
    return {
      dom: element(
        'span',
        { class: 'md-picture', contenteditable: 'false' },
        picture,
        description,
      ),
      update: (next) => {
        const same = readImage(next.attrs.src)
        if (next.type !== N.chip || same?.path !== image.path) return false
        node = next
        if (document.activeElement !== description) description.value = same.alt
        return true
      },
      ignoreMutation: () => true,
      stopEvent: (event) => event.target === description,
      destroy: () => URL.revokeObjectURL(url),
    }
  }
}

export const editorNodeViews = (
  t: T,
  imageAt: (path: string) => PastedImage | undefined,
) => ({
  item: itemView(t),
  codeblock: codeView(t),
  raw: rawView(t),
  chip: chipView(t, imageAt),
})

function itemDecorations(doc: Node) {
  return DecorationSet.create(
    doc,
    blockRows(doc).flatMap(({ node, pos, item }) =>
      item
        ? [
            Decoration.node(
              pos,
              pos + node.nodeSize,
              {
                style: `--level:${item.level}`,
                'data-level': String(item.level % 3),
              },
              { number: item.shown },
            ),
          ]
        : [],
    ),
  )
}

function lineHint(state: EditorState, t: T, placeholder: string) {
  const { $from, empty } = state.selection
  const [only] = state.doc.childCount === 1 ? [state.doc.child(0)] : []
  if (only?.type === N.paragraph && only.content.size === 0)
    return { from: 0, to: only.nodeSize, hint: placeholder }
  if (!empty || $from.depth !== 1 || $from.parent.content.size > 0) return null
  if ($from.parent.type !== N.paragraph) return null
  return { from: $from.before(1), to: $from.after(1), hint: t('editor.hint') }
}

export function blockDecorations(t: T, placeholder: () => string) {
  return new Plugin<DecorationSet>({
    state: {
      init: (_config, state) => itemDecorations(state.doc),
      apply: (tr, decorations) =>
        tr.docChanged ? itemDecorations(tr.doc) : decorations,
    },
    props: {
      decorations(state) {
        const items = this.getState(state) ?? DecorationSet.empty
        const hint = lineHint(state, t, placeholder())
        return hint
          ? items.add(state.doc, [
              Decoration.node(hint.from, hint.to, {
                class: 'md-hint',
                'data-hint': hint.hint,
              }),
            ])
          : items
      },
    },
  })
}
