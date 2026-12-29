import {
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  useId,
} from 'react'
import {
  ArrowUUpLeftIcon,
  ArrowUUpRightIcon,
  CodeIcon,
  LinkIcon,
  PlusIcon,
  TextBIcon,
  TextIndentIcon,
  TextItalicIcon,
  TextOutdentIcon,
  TextStrikethroughIcon,
  type Icon,
} from '@phosphor-icons/react'
import { toggleMark } from 'prosemirror-commands'
import { gapCursor } from 'prosemirror-gapcursor'
import { history, redo, undo } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import type { MarkType } from 'prosemirror-model'
import { EditorState, Selection, type Command } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { Toolbar } from 'radix-ui'
import { Input } from '@artifactshare/ui/input'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@artifactshare/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@artifactshare/ui/tooltip'
import { useLatestRef } from '~/hooks/use-latest-ref'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/lib/i18n'
import { ACCEPTED_IMAGE_TYPES, type PastedImage } from '~/lib/pasted-images'
import { cn } from '@artifactshare/ui/utils'
import { insertImages } from './block-kinds'
import { copiedMarkdown, pasteInto } from './clipboard'
import {
  canIndent,
  editorKeys,
  indentItems,
  linkRange,
  linkTarget,
  setLink,
  typedMarkdown,
} from './commands'
import './markdown-editor.css'
import {
  blockDecorations,
  editorNodeViews,
  leaveSource,
  openSelectedSource,
} from './node-views'
import { parseMarkdown } from './parse-markdown'
import { M, N } from './schema'
import { serializeMarkdown } from './serialize-markdown'
import {
  addBlock,
  chooseKind,
  cancelSlashMenu,
  optionId,
  SLASH_MENU_ID,
  slashMenu,
  slashMenuOf,
} from './slash-menu'

export type MarkdownField = {
  readonly element: HTMLElement | null
  insertImages: (paths: readonly string[]) => void
  leaveInnerField: () => boolean
}

export type MarkdownFieldProps = {
  ref: Ref<MarkdownField>
  markdown: string
  images: readonly PastedImage[]
  busy: boolean
  invalid: boolean
  describedBy?: string
  placeholder: string
  onMarkdownChange: (markdown: string) => void
  onFiles: (files: FileList) => void
}

export function MarkdownEditor(props: MarkdownFieldProps) {
  const { ref, busy, invalid, describedBy, onFiles } = props
  const { t } = useT()
  const latest = useLatestRef({ ...props, t })
  const [editor, setEditor] = useState<Editor | null>(null)
  const [linking, setLinking] = useState<LinkRange>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)

  const mount = useCallback(
    (host: HTMLDivElement) => {
      const { markdown, t: label } = latest.current
      const pickImages = () => imageInputRef.current?.click()
      const view = new EditorView(host, {
        state: EditorState.create({
          doc: parseMarkdown(markdown),
          plugins: [
            slashMenu(label, pickImages),
            blockDecorations(label, () => latest.current.placeholder),
            typedMarkdown,
            keymap({
              Enter: (_state, _dispatch, current) =>
                current ? openSelectedSource(current) : false,
              'Mod-k': (state) => {
                setLinking(linkRange(state))
                return true
              },
            }),
            ...editorKeys,
            history(),
            gapCursor(),
          ],
        }),
        nodeViews: editorNodeViews(label, (path) =>
          latest.current.images.find((image) => image.path === path),
        ),
        handleDOMEvents: {
          keydown: (_view, event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'k')
              event.stopPropagation()
            return false
          },
        },
        handlePaste: (current, event) =>
          pasteInto(current, event.clipboardData, (files) =>
            latest.current.onFiles(files),
          ),
        handleDrop: (current, event) => {
          if (!event.dataTransfer?.types.includes('Files')) return false
          const at = current.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          })
          if (at)
            current.dispatch(
              current.state.tr.setSelection(
                Selection.near(current.state.doc.resolve(at.pos)),
              ),
            )
          return true
        },
        handleClick: (_view, _pos, event) => {
          if (event.target instanceof Element && event.target.closest('a'))
            event.preventDefault()
          return false
        },
        clipboardTextSerializer: copiedMarkdown,
        dispatchTransaction(tr) {
          const next = view.state.apply(tr)
          view.updateState(next)
          setEditor({ view, state: next })
          if (tr.docChanged)
            latest.current.onMarkdownChange(serializeMarkdown(next.doc))
        },
      })
      setEditor({ view, state: view.state })
      const active = document.activeElement
      if (!active || active === document.body || active.contains(host))
        view.focus()
      return () => view.destroy()
    },
    [latest],
  )

  useImperativeHandle(
    ref,
    () => ({
      get element() {
        return editor?.view.dom ?? null
      },
      insertImages: (paths) => {
        if (!editor) return
        editor.view.dispatch(insertImages(editor.view.state, paths))
        editor.view.focus()
      },
      leaveInnerField: () => {
        const active = document.activeElement
        if (!editor || active === editor.view.dom) return false
        if (!editor.view.dom.contains(active)) return false
        if (active instanceof HTMLTextAreaElement)
          leaveSource(editor.view, false)
        else editor.view.focus()
        return true
      },
    }),
    [editor],
  )

  const syncAttributes = useCallback(
    (host: HTMLDivElement | null) => {
      if (!host || !editor) return
      for (const field of host.querySelectorAll<
        HTMLInputElement | HTMLTextAreaElement
      >('.md-editor :is(input, textarea)'))
        field.readOnly = busy
      editor.view.setProps({
        editable: () => !busy,
        decorations: ({ doc }) =>
          linking &&
          DecorationSet.create(doc, [
            Decoration.inline(linking.from, linking.to, {
              class: 'md-linking',
            }),
          ]),
        attributes: {
          role: 'textbox',
          tabindex: '0',
          'aria-multiline': 'true',
          'aria-label': t('upload.paste.label'),
          ...(busy ? { 'aria-readonly': 'true' } : {}),
          ...(invalid ? { 'aria-invalid': 'true' } : {}),
          ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        },
      })
    },
    [editor, busy, linking, invalid, describedBy, t],
  )

  return (
    <div ref={syncAttributes} className="flex min-h-0 flex-1 flex-col">
      <EditorToolbar
        editor={editor}
        busy={busy}
        linking={linking}
        onLinkingChange={setLinking}
      />
      <div ref={mount} className="md-editor min-h-0 flex-1 overflow-y-auto" />
      {editor ? (
        <SlashMenu
          editor={editor}
          onPickImages={() => imageInputRef.current?.click()}
        />
      ) : null}
      <input
        ref={imageInputRef}
        className="hidden"
        type="file"
        multiple
        aria-label={t('editor.kind.image')}
        accept={ACCEPTED_IMAGE_TYPES}
        onChange={(event) => {
          const { currentTarget } = event
          if (currentTarget.files) onFiles(currentTarget.files)
          currentTarget.value = ''
        }}
      />
    </div>
  )
}

type Editor = { view: EditorView; state: EditorState }
type LinkRange = ReturnType<typeof linkRange>
type Linking = {
  linking: LinkRange
  onLinkingChange: (range: LinkRange) => void
}

const MARKS: readonly { label: TKey; icon: Icon; mark: MarkType }[] = [
  { label: 'editor.bold', icon: TextBIcon, mark: M.strong },
  { label: 'editor.italic', icon: TextItalicIcon, mark: M.em },
  { label: 'editor.strike', icon: TextStrikethroughIcon, mark: M.strike },
  { label: 'editor.code', icon: CodeIcon, mark: M.code },
]

function hasActiveMark(
  { selection, storedMarks, doc }: EditorState,
  mark: MarkType,
) {
  const { $from, from, to, empty } = selection
  return empty
    ? mark.isInSet(storedMarks ?? $from.marks()) !== undefined
    : doc.rangeHasMark(from, to, mark)
}

function EditorToolbar({
  editor,
  busy,
  linking,
  onLinkingChange,
}: {
  editor: Editor | null
  busy: boolean
} & Linking) {
  const { t } = useT()
  const run = (command: Command) => {
    if (!editor) return
    command(editor.view.state, editor.view.dispatch, editor.view)
    editor.view.focus()
  }
  const can = (command: Command) =>
    !busy && editor !== null && command(editor.state)
  const formatting =
    editor?.state.selection.$from.depth === 1 &&
    editor.state.selection.$from.parent.type !== N.codeblock
  return (
    <Toolbar.Root
      aria-label={t('editor.toolbar')}
      className="border-divider max-nav:justify-between max-nav:px-1 flex shrink-0 items-center gap-0.5 border-b px-3 py-1"
    >
      <ToolButton
        label={t('editor.addBlock')}
        disabled={busy || !editor}
        onClick={() => {
          if (editor) addBlock(editor.view)
        }}
      >
        <PlusIcon aria-hidden="true" />
      </ToolButton>
      {MARKS.map(({ label, icon: MarkIcon, mark }) => (
        <ToolButton
          key={label}
          label={t(label)}
          pressed={editor !== null && hasActiveMark(editor.state, mark)}
          disabled={busy || !formatting}
          onClick={() => run(toggleMark(mark))}
        >
          <MarkIcon aria-hidden="true" />
        </ToolButton>
      ))}
      <LinkTool
        editor={editor}
        busy={busy}
        linking={linking}
        onLinkingChange={onLinkingChange}
      />
      <ToolButton
        label={t('editor.outdent')}
        disabled={busy || !editor || !canIndent(editor.state, -1)}
        onClick={() => run(indentItems(-1))}
      >
        <TextOutdentIcon aria-hidden="true" />
      </ToolButton>
      <ToolButton
        label={t('editor.indent')}
        disabled={busy || !editor || !canIndent(editor.state, 1)}
        onClick={() => run(indentItems(1))}
      >
        <TextIndentIcon aria-hidden="true" />
      </ToolButton>
      <span aria-hidden="true" className="max-nav:hidden flex-1" />
      <ToolButton
        label={t('editor.undo')}
        disabled={!can(undo)}
        onClick={() => run(undo)}
      >
        <ArrowUUpLeftIcon aria-hidden="true" />
      </ToolButton>
      <ToolButton
        label={t('editor.redo')}
        disabled={!can(redo)}
        onClick={() => run(redo)}
      >
        <ArrowUUpRightIcon aria-hidden="true" />
      </ToolButton>
    </Toolbar.Root>
  )
}

function ToolButton({
  label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string
  pressed?: boolean
  disabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toolbar.Button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          className={cn(
            'text-muted-foreground hover:bg-accent focus-visible:ring-ring grid size-8 shrink-0 place-items-center rounded-md outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-40',
            'max-nav:h-11 max-nav:w-auto max-nav:min-w-8 max-nav:flex-1',
            pressed && 'bg-link-soft text-link hover:bg-link-soft',
          )}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClick}
        >
          <span className="[&_svg]:size-4.5">{children}</span>
        </Toolbar.Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function LinkTool({
  editor,
  busy,
  linking,
  onLinkingChange,
}: { editor: Editor | null; busy: boolean } & Linking) {
  const { t } = useT()
  const addressRef = useRef<HTMLInputElement>(null)
  const problemId = useId()
  const available = editor ? linkRange(editor.state) : null
  const [refused, setRefused] = useState(false)
  const close = () => {
    setRefused(false)
    onLinkingChange(null)
  }
  const apply = () => {
    const target = linkTarget(addressRef.current?.value ?? '')
    if (target === null) {
      setRefused(true)
      return false
    }
    if (editor && linking)
      editor.view.dispatch(setLink(editor.view.state, linking, target))
    close()
    return true
  }
  return (
    <Popover
      open={linking !== null}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <PopoverAnchor asChild>
        <span className="max-nav:flex max-nav:flex-1">
          <ToolButton
            label={t('editor.link')}
            pressed={editor !== null && hasActiveMark(editor.state, M.link)}
            disabled={busy || !available}
            onClick={() => onLinkingChange(available)}
          >
            <LinkIcon aria-hidden="true" />
          </ToolButton>
        </span>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        aria-label={t('editor.link')}
        className="w-72 p-2"
        onInteractOutside={(event) => {
          if (!apply()) event.preventDefault()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          editor?.view.focus()
        }}
      >
        <Input
          ref={addressRef}
          aria-label={t('editor.linkAddress')}
          placeholder="https://"
          type="url"
          enterKeyHint="done"
          className="max-nav:h-11"
          aria-invalid={refused || undefined}
          aria-describedby={refused ? problemId : undefined}
          onChange={() => setRefused(false)}
          defaultValue={linking?.href}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            apply()
          }}
        />
        {refused ? (
          <p
            id={problemId}
            role="alert"
            className="text-destructive px-1 pt-2 text-sm"
          >
            {t('editor.linkInvalid')}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function SlashMenu({
  editor: { view, state },
  onPickImages,
}: {
  editor: Editor
  onPickImages: () => void
}) {
  const { t } = useT()
  const menu = slashMenuOf(state)
  const from = menu?.from
  const anchorRef = useLatestRef({
    getBoundingClientRect: () => {
      const { left, top, bottom } = view.coordsAtPos(from ?? 0)
      return new DOMRect(left, top, 0, bottom - top)
    },
  })
  const showChosen = useCallback((option: HTMLDivElement | null) => {
    option?.scrollIntoView({ block: 'nearest' })
  }, [])
  if (!menu) return null
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) cancelSlashMenu(view)
      }}
    >
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        key={menu.from}
        id={SLASH_MENU_ID}
        role="listbox"
        aria-label={t('editor.addBlock')}
        align="start"
        collisionPadding={8}
        className="md-block-menu w-60 overflow-y-auto p-1"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
      >
        {menu.kinds.map((kind, index) => {
          const { id, label, icon: KindIcon, hint } = kind
          const chosen = index === menu.at
          return (
            <div
              key={id}
              id={optionId(kind)}
              ref={chosen ? showChosen : undefined}
              role="option"
              aria-selected={chosen}
              tabIndex={-1}
              className={cn(
                'hover:bg-accent max-nav:min-h-11 flex min-h-8 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm',
                chosen && 'bg-nav-current hover:bg-nav-current',
              )}
              onClick={() => chooseKind(view, kind, onPickImages)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') chooseKind(view, kind, onPickImages)
              }}
            >
              <KindIcon
                aria-hidden="true"
                className="text-muted-foreground size-4.5"
              />
              <span className="flex-1">{t(label)}</span>
              {hint ? (
                <kbd className="text-faint font-mono text-xs">{hint}</kbd>
              ) : null}
            </div>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
