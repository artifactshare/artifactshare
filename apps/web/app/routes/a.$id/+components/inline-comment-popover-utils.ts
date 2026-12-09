import {
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import { useEventListener } from '~/hooks/use-event-listener'
import { useMediaQuery } from '~/hooks/use-media-query'
import { type TextSelectionMessage } from '~/lib/csp-reporter'
import { type PendingTextAnchor } from './viewer-comment-types'

export function useInlinePopoverOutsideDismiss(
  popoverRef: { current: HTMLElement | null },
  enabled: boolean,
  onClose: () => void,
) {
  useEventListener(
    enabled ? 'document' : null,
    'pointerdown',
    (event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (popoverRef.current?.contains(target)) return
      const path = event.composedPath()
      if (path.some(isInlinePopoverPortalElement)) {
        return
      }
      if (hasOpenInlinePopoverMenu(popoverRef.current)) return
      onClose()
    },
    { capture: true },
  )
}

function hasOpenInlinePopoverMenu(popover: HTMLElement | null): boolean {
  return Boolean(
    popover?.querySelector(
      '[data-slot="dropdown-menu-trigger"][data-state="open"]',
    ),
  )
}

function isInlinePopoverPortalElement(target: EventTarget): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest(
      [
        '[data-radix-popper-content-wrapper]',
        '[data-slot="dropdown-menu-content"]',
        '[data-slot="alert-dialog-content"]',
        '[data-slot="alert-dialog-overlay"]',
      ].join(', '),
    ),
  )
}

export function useInlinePopoverPosition(
  popoverRef: { current: HTMLElement | null },
  rect: TextSelectionMessage['rect'] | null,
  width: number,
  enabled: boolean,
) {
  const [style, setStyle] = useState<CSSProperties>(() =>
    rect ? popoverStyle(rect, width, null) : {},
  )

  useLayoutEffect(() => {
    if (!enabled || !rect) return
    const anchorRect = rect

    function updatePosition() {
      setStyle(
        popoverStyle(
          anchorRect,
          width,
          popoverRef.current?.getBoundingClientRect().height ?? null,
        ),
      )
    }

    updatePosition()
    const frameId = window.requestAnimationFrame(updatePosition)
    window.addEventListener('resize', updatePosition)
    return () => {
      window.cancelAnimationFrame(frameId)
      window.removeEventListener('resize', updatePosition)
    }
  }, [enabled, popoverRef, rect, width])

  return style
}

function popoverStyle(
  rect: TextSelectionMessage['rect'],
  width: number,
  measuredHeight: number | null,
): CSSProperties {
  const arrowSize = 12
  const gap = 12
  const margin = 12
  const preferredArrowLeft = 48
  const viewportWidth = typeof window === 'undefined' ? 1440 : window.innerWidth
  const viewportHeight =
    typeof window === 'undefined' ? 900 : window.innerHeight
  const height = measuredHeight ?? 320
  const anchorCenter = rect.left + rect.width / 2
  const left = Math.max(
    margin,
    Math.min(
      viewportWidth - width - margin,
      anchorCenter - preferredArrowLeft - arrowSize / 2,
    ),
  )
  const arrowLeft = Math.max(
    18,
    Math.min(width - 18, anchorCenter - left - arrowSize / 2),
  )
  const belowTop = rect.top + rect.height + gap
  const aboveTop = rect.top - gap - height
  const spaceBelow = viewportHeight - belowTop - margin
  const spaceAbove = rect.top - gap - margin
  const side =
    spaceBelow >= height || spaceBelow >= spaceAbove ? 'below' : 'above'
  const top =
    side === 'below'
      ? Math.min(belowTop, viewportHeight - height - margin)
      : Math.max(margin, aboveTop)
  return {
    top,
    left,
    '--as-popover-arrow-left': `${arrowLeft}px`,
    '--as-popover-arrow-top': side === 'below' ? '-7px' : 'auto',
    '--as-popover-arrow-bottom': side === 'below' ? 'auto' : '-7px',
    '--as-popover-arrow-transform':
      side === 'below' ? 'rotate(45deg)' : 'rotate(225deg)',
  } as CSSProperties
}

export function withoutRect(anchor: PendingTextAnchor) {
  return {
    locus: anchor.locus,
    selectorFormat: anchor.selectorFormat,
    textHash: anchor.textHash,
    ambiguousAtCreation: anchor.ambiguousAtCreation,
    versionId: anchor.versionId,
    quotedText: anchor.quotedText,
    prefixText: anchor.prefixText,
    suffixText: anchor.suffixText,
    textStart: anchor.textStart,
    textEnd: anchor.textEnd,
    cssPath: anchor.cssPath,
    ...(anchor.targetPath ? { targetPath: anchor.targetPath } : {}),
  }
}

export function pendingAnchorKey(anchor: PendingTextAnchor): string {
  return `${anchor.textStart}:${anchor.textEnd}:${anchor.quotedText}`
}

const INLINE_POPOVER_BASE_CLASS =
  'bg-background border-border fixed z-(--z-modal) grid gap-0 border p-0 shadow-[var(--shadow-pop)]'
const INLINE_POPOVER_SHEET_CLASS =
  'inset-x-0 overflow-y-auto rounded-t-[var(--r-lg)] border-x-0 border-b-0'

export function inlinePopoverClassName(
  sheetAboveKeyboard: boolean,
  floatingClassName: string,
) {
  return `${INLINE_POPOVER_BASE_CLASS} ${
    sheetAboveKeyboard ? INLINE_POPOVER_SHEET_CLASS : floatingClassName
  }`
}

export function useInlinePopoverLayout(
  popoverRef: { current: HTMLElement | null },
  rect: TextSelectionMessage['rect'] | null,
  width: number,
  enabled: boolean,
): { sheetAboveKeyboard: boolean; style: CSSProperties } {
  const sheetAboveKeyboard = useMediaQuery('(pointer: coarse)')
  const position = useInlinePopoverPosition(
    popoverRef,
    rect,
    width,
    enabled && !sheetAboveKeyboard,
  )
  const tracking = enabled && sheetAboveKeyboard
  const bottom = useSyncExternalStore(
    tracking ? subscribeVisualViewport : subscribeNothing,
    tracking ? visualViewportBottomInset : zero,
    zero,
  )
  const maxHeight = useSyncExternalStore(
    tracking ? subscribeVisualViewport : subscribeNothing,
    tracking ? visualViewportHeight : zero,
    zero,
  )
  if (!sheetAboveKeyboard) return { sheetAboveKeyboard, style: position }
  return {
    sheetAboveKeyboard,
    style: {
      bottom,
      maxHeight: maxHeight || undefined,
      paddingBottom: bottom === 0 ? 'env(safe-area-inset-bottom)' : undefined,
    },
  }
}

function subscribeVisualViewport(onChange: () => void) {
  const viewport = window.visualViewport
  viewport?.addEventListener('resize', onChange)
  viewport?.addEventListener('scroll', onChange)
  return () => {
    viewport?.removeEventListener('resize', onChange)
    viewport?.removeEventListener('scroll', onChange)
  }
}

function visualViewportBottomInset() {
  const viewport = window.visualViewport
  if (!viewport) return 0
  return Math.max(
    0,
    document.documentElement.clientHeight -
      viewport.offsetTop -
      viewport.height,
  )
}

function visualViewportHeight() {
  return window.visualViewport?.height ?? window.innerHeight
}

function subscribeNothing() {
  return () => {}
}

function zero() {
  return 0
}
