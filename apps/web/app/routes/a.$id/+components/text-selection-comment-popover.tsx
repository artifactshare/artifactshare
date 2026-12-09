import type { ChangeCommentThreads } from './comment-history'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { IconButton } from '~/components/app/icon-button'
import { MAX_COMMENT_BODY_LENGTH } from '~/lib/comments'
import { useT } from '~/hooks/use-t'
import { useLatestRef } from '~/hooks/use-latest-ref'
import { CommentQuote, submitOnModEnter } from './comment-thread-parts'
import { useCommentMutations } from './use-comment-mutations'
import { type PendingTextAnchor } from './viewer-comment-types'
import {
  useInlinePopoverOutsideDismiss,
  useInlinePopoverPosition,
  useVisualViewportBottomInset,
  withoutRect,
} from './inline-comment-popover-utils'
import { ChatTextIcon, XIcon } from '@phosphor-icons/react'
import { Textarea } from '~/components/ui/textarea'
import { useMediaQuery } from '~/hooks/use-media-query'
import { cn } from '~/lib/utils'

export function TextSelectionCommentPopover({
  shareableId,
  anchor,
  isCurrentShareableId,
  onThreadsChange,
  onClose,
}: {
  shareableId: string
  anchor: PendingTextAnchor
  isCurrentShareableId: (shareableId: string) => boolean
  onThreadsChange: ChangeCommentThreads
  onClose: () => void
}) {
  const { t } = useT()
  const [body, setBody] = useState('')
  const latestBody = useLatestRef(body)
  const popoverRef = useRef<HTMLElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const { mutate, pendingKeys } = useCommentMutations({
    shareableId,
    isCurrentShareableId,
    onThreadsChange,
  })
  const pending = pendingKeys.has('create-thread')

  useEffect(() => {
    textareaRef.current?.focus({ preventScroll: true })
  }, [])
  useInlinePopoverOutsideDismiss(popoverRef, true, onClose)
  const sheetAboveKeyboard = useMediaQuery('(pointer: coarse)')
  const popoverPosition = useInlinePopoverPosition(
    popoverRef,
    anchor.rect,
    300,
    !sheetAboveKeyboard,
  )
  const keyboardInset = useVisualViewportBottomInset(sheetAboveKeyboard)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!body.trim() || pending) return
    const submittedBody = body
    const ok = await mutate(
      {
        intent: 'create-thread',
        body: submittedBody,
        anchor: withoutRect(anchor),
      },
      'create-thread',
    )
    if (ok && latestBody.current === submittedBody) onClose()
  }

  return (
    <aside
      ref={popoverRef}
      className={cn(
        'bg-background border-border fixed z-(--z-modal) grid gap-0 border p-0 shadow-[var(--shadow-pop)]',
        sheetAboveKeyboard
          ? 'inset-x-0 rounded-t-[var(--r-lg)] border-x-0 border-b-0 pb-[env(safe-area-inset-bottom)]'
          : 'before:bg-background before:border-border w-[var(--width-text-selection-popover)] rounded-[var(--r-lg)] before:absolute before:top-[var(--as-popover-arrow-top,-7px)] before:bottom-[var(--as-popover-arrow-bottom,auto)] before:left-[var(--as-popover-arrow-left,52px)] before:size-3 before:[transform:var(--as-popover-arrow-transform,var(--popover-arrow-transform))] before:border-t before:border-l',
      )}
      style={sheetAboveKeyboard ? { bottom: keyboardInset } : popoverPosition}
      role="region"
      aria-label={t('comments.addInlineTitle')}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <div className="text-muted-foreground border-divider flex min-h-10 items-center justify-between gap-2 border-b px-2.5 py-2 text-xs">
        <span className="text-foreground gap-comment-gap inline-flex min-w-0 items-center font-bold">
          <span
            className="[&_svg]:size-icon-popover bg-link-soft text-link inline-flex size-5 items-center justify-center rounded-full"
            aria-hidden="true"
          >
            <ChatTextIcon />
          </span>
          {t('comments.addInlineTitle')}
        </span>
        <IconButton
          type="button"
          icon={XIcon}
          size="md"
          aria-label={t('common.close')}
          onClick={onClose}
        />
      </div>
      <form
        className="bg-background grid gap-2 px-2.5 pt-2 pb-2.5"
        onSubmit={submit}
      >
        <CommentQuote text={anchor.quotedText} />
        <Textarea
          ref={textareaRef}
          className="text-foreground min-h-comment-textarea-sm bg-card w-full resize-y rounded-[var(--r-lg)] p-2.5 text-sm"
          value={body}
          maxLength={MAX_COMMENT_BODY_LENGTH}
          aria-label={t('comments.newLabel')}
          placeholder={t('comments.newTextPlaceholder')}
          onChange={(event) => setBody(event.currentTarget.value)}
          onKeyDown={submitOnModEnter}
        />
        <span role="status" className="sr-only">
          {pending ? t('comments.sending') : ''}
        </span>
        <div className="flex justify-end">
          <Button
            type="submit"
            aria-keyshortcuts="Meta+Enter Control+Enter"
            variant="default"
            size="sm"
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            disabled={!body.trim()}
            aria-disabled={pending || undefined}
            aria-busy={pending || undefined}
          >
            {t(pending ? 'comments.sending' : 'comments.comment')}
          </Button>
        </div>
      </form>
    </aside>
  )
}
