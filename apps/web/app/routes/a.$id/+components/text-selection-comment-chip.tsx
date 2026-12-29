import { useRef } from 'react'
import { useMediaQuery } from '~/hooks/use-media-query'
import { useT } from '~/hooks/use-t'
import { cn } from '@artifactshare/ui/utils'
import { type PendingTextAnchor } from './viewer-comment-types'
import {
  useInlinePopoverOutsideDismiss,
  useInlinePopoverPosition,
} from './inline-comment-popover-utils'
import { ChatTextIcon } from '@phosphor-icons/react'

export function TextSelectionCommentChip({
  anchor,
  onStart,
  onDismiss,
}: {
  anchor: PendingTextAnchor
  onStart: () => void
  onDismiss: () => void
}) {
  const { t } = useT()
  const chipRef = useRef<HTMLDivElement | null>(null)
  const dockedClearOfNativeSelectionMenu = useMediaQuery(COARSE_POINTER_QUERY)
  useInlinePopoverOutsideDismiss(chipRef, true, onDismiss)
  const position = useInlinePopoverPosition(
    chipRef,
    anchor.rect,
    SELECTION_CHIP_WIDTH,
    !dockedClearOfNativeSelectionMenu,
  )

  return (
    <div
      ref={chipRef}
      className={
        dockedClearOfNativeSelectionMenu
          ? 'pointer-events-none fixed inset-x-0 z-(--z-modal) flex justify-center'
          : 'fixed z-(--z-modal)'
      }
      style={dockedClearOfNativeSelectionMenu ? DOCKED_CHIP_POSITION : position}
    >
      <button
        type="button"
        className={cn(
          'bg-background text-foreground hover:bg-muted [&_svg]:size-icon-comment border-border [&_svg]:text-link pointer-events-auto inline-flex cursor-pointer items-center gap-1.5 rounded-full border py-1.5 pr-3 pl-2.5 text-sm leading-(--lh-tight) font-bold shadow-[var(--shadow-pop)] transition-[background] duration-[var(--duration-fast)]',
          dockedClearOfNativeSelectionMenu &&
            'active:bg-muted min-h-11 pr-4 pl-3.5',
        )}
        aria-label={t('comments.addInlineTitle')}
        onClick={onStart}
      >
        <ChatTextIcon aria-hidden="true" />
        <span>
          {t(
            dockedClearOfNativeSelectionMenu
              ? 'comments.addInlineTitle'
              : 'comments.comment',
          )}
        </span>
      </button>
    </div>
  )
}

const SELECTION_CHIP_WIDTH = 132
const DOCKED_CHIP_POSITION = {
  bottom: 'max(var(--spacing-4), env(safe-area-inset-bottom))',
}
const COARSE_POINTER_QUERY = '(pointer: coarse)'
