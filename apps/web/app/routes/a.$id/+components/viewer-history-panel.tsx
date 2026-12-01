import { HistoryPanel } from './history-panel'
import type { ComponentProps, RefObject } from 'react'
import type { ViewerShellArtifact } from './viewer-shell'
import type { ViewerPanel } from './viewer-shell-state'

type HistoryProps = ComponentProps<typeof HistoryPanel>
type ViewerHistoryPanelProps = {
  artifact: Pick<
    ViewerShellArtifact,
    | 'id'
    | 'canChangeRetention'
    | 'retainVersions'
    | 'publisherManaged'
    | 'extraProtectedCurrentVersion'
    | 'versions'
  >
  state: {
    openPanel: ViewerPanel | null
    chromeCollapsed: boolean
    uploading: boolean
    dropActive: boolean
  }
  onOpen: () => void
  onClose: () => void
  canReplaceFile: boolean
  submitReplaceVersion: HistoryProps['onSubmit']
  replaceMode: HistoryProps['replaceMode']
  historyReturnFocusRef: RefObject<HTMLElement | null>
  collapseToggleRef: RefObject<HTMLButtonElement | null>
}

export function ViewerHistoryPanel({
  artifact,
  state,
  onOpen,
  onClose,
  canReplaceFile,
  submitReplaceVersion,
  replaceMode,
  historyReturnFocusRef,
  collapseToggleRef,
}: ViewerHistoryPanelProps) {
  return (
    <HistoryPanel
      artifactId={artifact.id}
      canChangeRetention={artifact.canChangeRetention}
      retainVersions={artifact.retainVersions}
      publisherManaged={artifact.publisherManaged}
      extraProtectedCurrentVersion={artifact.extraProtectedCurrentVersion}
      versions={artifact.versions ?? []}
      open={state.openPanel === 'history'}
      onOpenChange={(open) => (open ? onOpen() : onClose())}
      returnFocusRef={historyReturnFocusRef}
      collapsedFallbackRef={collapseToggleRef}
      topbarCollapsed={state.chromeCollapsed}
      canReplaceFile={canReplaceFile}
      onSubmit={canReplaceFile ? submitReplaceVersion : undefined}
      replaceMode={replaceMode}
      uploading={state.uploading}
      dropActive={state.dropActive}
    />
  )
}
