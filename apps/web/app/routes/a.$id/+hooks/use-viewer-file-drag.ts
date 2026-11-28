import { useEventListener } from '~/hooks/use-event-listener'
import { hasLocalFiles } from '../+components/drag-files'

export type ViewerFileDragInput = {
  enabled: boolean
  onFilesEntered: () => void
  onDragFinished: () => void
}

export function useViewerFileDrag({
  enabled,
  onFilesEntered,
  onDragFinished,
}: ViewerFileDragInput): void {
  const target = enabled ? 'window' : null
  useEventListener(
    target,
    'dragenter',
    (event) => {
      if (!hasLocalFiles(event.dataTransfer)) return
      onFilesEntered()
    },
    { capture: true },
  )
  useEventListener(target, 'dragend', () => onDragFinished(), {
    capture: true,
  })
  // OS file drag は drag source が OS のため `dragend` が window で発火しない。
  useEventListener(target, 'drop', () => onDragFinished(), { capture: true })
  useEventListener(
    target,
    'dragleave',
    (event) => {
      if (event.relatedTarget !== null) return
      onDragFinished()
    },
    { capture: true },
  )
}
