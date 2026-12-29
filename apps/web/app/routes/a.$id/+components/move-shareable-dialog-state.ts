import type { MoveDestinationsResult } from '~/modules/organize'
import type { MoveAudiencePreview } from '~/lib/move-audience-delta'

export type MoveDestinations = Extract<MoveDestinationsResult, { kind: 'ok' }>

export type MoveAudience =
  | MoveAudiencePreview
  | 'checking'
  | 'failed'
  | 'retrying'

export interface MoveShareableDialogState {
  destinations: MoveDestinations | null
  query: string
  selected: string | null
  loadFailed: boolean
  shareWithProject: boolean
  slackMuted: boolean
  audiences: Record<string, MoveAudience>
}

export type MoveShareableDialogAction =
  | { type: 'opened' }
  | { type: 'loaded'; destinations: MoveDestinations }
  | { type: 'load-failed' }
  | { type: 'select'; value: string }
  | { type: 'set-query'; value: string }
  | { type: 'set-share-with-project'; value: boolean }
  | { type: 'set-slack-muted'; value: boolean }
  | {
      type: 'set-audience'
      destination: string
      audience: MoveAudience
    }

export const INBOX_VALUE = 'inbox'

function moveRequestDestination(
  selected: string,
): 'home' | { project_id: string } {
  return selected === INBOX_VALUE ? 'home' : { project_id: selected }
}

export function moveRequestBody(
  selected: string,
  keepVisibility: boolean,
  slackMuted = false,
) {
  return {
    destination: moveRequestDestination(selected),
    ...(keepVisibility ? { keep_visibility: true } : {}),
    ...(slackMuted ? { slack_notify: false } : {}),
  }
}

export function createMoveShareableDialogState(): MoveShareableDialogState {
  return {
    destinations: null,
    query: '',
    selected: null,
    loadFailed: false,
    shareWithProject: true,
    slackMuted: false,
    audiences: {},
  }
}

export function moveShareableDialogReducer(
  state: MoveShareableDialogState,
  action: MoveShareableDialogAction,
): MoveShareableDialogState {
  switch (action.type) {
    case 'opened':
      return createMoveShareableDialogState()
    case 'loaded':
      return {
        ...state,
        destinations: action.destinations,
        loadFailed: false,
      }
    case 'load-failed':
      return { ...state, destinations: null, loadFailed: true }
    case 'select':
      return { ...state, selected: action.value }
    case 'set-query':
      return { ...state, query: action.value }
    case 'set-share-with-project':
      return { ...state, shareWithProject: action.value }
    case 'set-slack-muted':
      return { ...state, slackMuted: action.value }
    case 'set-audience':
      return {
        ...state,
        audiences: {
          ...state.audiences,
          [action.destination]: action.audience,
        },
      }
  }
}

export function isMoveDestinations(value: unknown): value is MoveDestinations {
  if (!value || typeof value !== 'object') return false
  return (value as { kind?: unknown }).kind === 'ok'
}

export function getFilteredMoveProjects(
  destinations: MoveDestinations | null,
  query: string,
): MoveDestinations['projects'] {
  const normalizedQuery = normalizeMoveQuery(query)
  return (
    destinations?.projects.filter((project) =>
      project.name.toLowerCase().includes(normalizedQuery),
    ) ?? []
  )
}

function normalizeMoveQuery(query: string): string {
  return query.trim().toLowerCase()
}

export function getSelectableMoveValues(
  destinations: MoveDestinations | null,
  filteredProjects: MoveDestinations['projects'],
): string[] {
  if (!destinations) return []
  return [
    ...(destinations.inbox === null || destinations.inbox.isCurrent
      ? []
      : [INBOX_VALUE]),
    ...filteredProjects.reduce<string[]>((acc, project) => {
      if (!project.isCurrent) acc.push(project.containerId)
      return acc
    }, []),
  ]
}

export function getEffectiveMoveSelection(
  selected: string | null,
  destinations: MoveDestinations | null,
  filteredProjects: MoveDestinations['projects'],
): string | null {
  if (selected === INBOX_VALUE) {
    return destinations?.inbox && !destinations.inbox.isCurrent
      ? selected
      : null
  }
  return filteredProjects.some(
    (project) => !project.isCurrent && project.containerId === selected,
  )
    ? selected
    : null
}

export function withoutCurrentPlace(
  destinations: MoveDestinations,
): MoveDestinations {
  return {
    ...destinations,
    inbox: destinations.inbox && { isCurrent: false },
    projects: destinations.projects.map((project) => ({
      ...project,
      isCurrent: false,
    })),
  }
}

export function moveAudienceUrl(ids: readonly string[], selected: string) {
  const query = new URLSearchParams(ids.map((id) => ['id', id]))
  if (selected !== INBOX_VALUE) query.set('project', selected)
  return `/api/shareables/move-audience?${query}`
}

export function isMoveAudiencePreview(
  audience: MoveAudience | undefined,
): audience is MoveAudiencePreview {
  return typeof audience === 'object'
}
