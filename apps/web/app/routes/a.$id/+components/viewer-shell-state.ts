import { assertNever } from '~/lib/assert-never'

export type ViewerListOpenedFrom = 'meta' | 'menu'

export type ViewerPanel =
  | 'comments'
  | 'history'
  | 'viewers'
  | 'access-requests'
  | 'transcript'

type ViewerListCloseReason = 'user' | 'forced'

interface ViewerShellState {
  chromeCollapsed: boolean
  openPanel: ViewerPanel | null
  viewerListCloseReason: ViewerListCloseReason | null
  artifactId: string
  dropActive: boolean
  dropCatcherVisible: boolean
  uploading: boolean
}

type ViewerShellAction =
  | { type: 'chrome-collapsed-changed'; collapsed: boolean }
  | { type: 'panel-opened'; panel: ViewerPanel }
  | { type: 'panel-closed'; panel: ViewerPanel }
  | { type: 'artifact-changed'; artifactId: string }
  | { type: 'file-drag-entered' }
  | { type: 'drop-active-changed'; active: boolean }
  | { type: 'drop-finished' }
  | { type: 'uploading-changed'; uploading: boolean }

export function createViewerShellState(
  artifactId: string,
  openPanel: ViewerPanel | null = null,
): ViewerShellState {
  return {
    chromeCollapsed: false,
    openPanel,
    viewerListCloseReason: null,
    artifactId,
    dropActive: false,
    dropCatcherVisible: false,
    uploading: false,
  }
}

function withOpenPanel(
  state: ViewerShellState,
  panel: ViewerPanel,
): ViewerShellState {
  return {
    ...state,
    openPanel: panel,
    viewerListCloseReason: panel === 'viewers' ? null : 'forced',
  }
}

export function viewerShellReducer(
  state: ViewerShellState,
  action: ViewerShellAction,
): ViewerShellState {
  switch (action.type) {
    case 'chrome-collapsed-changed':
      return { ...state, chromeCollapsed: action.collapsed }
    case 'panel-opened':
      return withOpenPanel(state, action.panel)
    case 'panel-closed':
      return state.openPanel === action.panel
        ? {
            ...state,
            openPanel: null,
            viewerListCloseReason:
              action.panel === 'viewers' ? 'user' : state.viewerListCloseReason,
          }
        : state
    case 'artifact-changed':
      return {
        ...state,
        artifactId: action.artifactId,
        openPanel: null,
        viewerListCloseReason: 'forced',
      }
    case 'file-drag-entered':
      return {
        ...withOpenPanel(state, 'history'),
        dropActive: true,
        dropCatcherVisible: true,
      }
    case 'drop-active-changed':
      return { ...state, dropActive: action.active }
    case 'drop-finished':
      return { ...state, dropActive: false, dropCatcherVisible: false }
    case 'uploading-changed':
      return { ...state, uploading: action.uploading }
    default: {
      return assertNever(action)
    }
  }
}
