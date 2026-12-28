import { describe, expect, test } from 'vitest'
import {
  INBOX_VALUE,
  createMoveShareableDialogState,
  getEffectiveMoveSelection,
  getFilteredMoveProjects,
  getSelectableMoveValues,
  isMoveDestinations,
  moveAudienceUrl,
  moveShareableDialogReducer,
  type MoveDestinations,
  withoutCurrentPlace,
} from './move-shareable-dialog-state'

const destinations: MoveDestinations = {
  kind: 'ok',
  shareable: { id: 's1', title: 'Long title' },
  inbox: { isCurrent: false },
  projects: [
    {
      containerId: 'project-current',
      name: 'Current Project',
      fileCount: 3,
      isCurrent: true,
    },
    {
      containerId: 'project-a',
      name: 'Northstar Weekly',
      fileCount: 12,
      isCurrent: false,
    },
    {
      containerId: 'project-b',
      name: 'Harbor Portal',
      fileCount: 2,
      isCurrent: false,
    },
  ],
}

describe('moveShareableDialogReducer', () => {
  test('resets query and selection when the dialog opens', () => {
    let state = createMoveShareableDialogState()
    state = moveShareableDialogReducer(state, {
      type: 'loaded',
      destinations,
    })
    state = moveShareableDialogReducer(state, {
      type: 'set-query',
      value: 'active',
    })
    state = moveShareableDialogReducer(state, {
      type: 'select',
      value: 'project-a',
    })

    state = moveShareableDialogReducer(state, { type: 'opened' })

    expect(state.destinations).toBeNull()
    expect(state.query).toBe('')
    expect(state.selected).toBeNull()
    expect(state.loadFailed).toBe(false)
  })

  test('keeps a load failure visible until the dialog is reopened', () => {
    let state = moveShareableDialogReducer(createMoveShareableDialogState(), {
      type: 'opened',
    })

    state = moveShareableDialogReducer(state, { type: 'load-failed' })

    expect(state.destinations).toBeNull()
    expect(state.loadFailed).toBe(true)
  })
})

describe('move destination view helpers', () => {
  test('keeps current destination out of keyboard selection order', () => {
    const filtered = getFilteredMoveProjects(destinations, '')

    expect(getSelectableMoveValues(destinations, filtered)).toEqual([
      INBOX_VALUE,
      'project-a',
      'project-b',
    ])
  })

  test('reports no selectable destination when Home is the only location', () => {
    const homeOnly: MoveDestinations = {
      ...destinations,
      inbox: { isCurrent: true },
      projects: [],
    }

    expect(
      getSelectableMoveValues(homeOnly, getFilteredMoveProjects(homeOnly, '')),
    ).toEqual([])
  })

  test('does not confirm a selected project hidden by search', () => {
    const filtered = getFilteredMoveProjects(destinations, 'harbor')

    expect(
      getEffectiveMoveSelection('project-a', destinations, filtered),
    ).toBeNull()
    expect(getEffectiveMoveSelection('project-b', destinations, filtered)).toBe(
      'project-b',
    )
  })

  test('does not confirm the current inbox', () => {
    const currentInboxDestinations: MoveDestinations = {
      ...destinations,
      inbox: { isCurrent: true },
    }

    expect(
      getEffectiveMoveSelection(
        INBOX_VALUE,
        currentInboxDestinations,
        getFilteredMoveProjects(currentInboxDestinations, ''),
      ),
    ).toBeNull()
  })

  test('accepts only destination loader data shape', () => {
    expect(isMoveDestinations(destinations)).toBe(true)
    expect(isMoveDestinations({ kind: 'not-found' })).toBe(false)
    expect(isMoveDestinations({ ...destinations, kind: 'error' })).toBe(false)
  })

  test('the share choice starts on and resets when the dialog opens again', () => {
    let state = moveShareableDialogReducer(createMoveShareableDialogState(), {
      type: 'set-share-with-project',
      value: false,
    })
    expect(state.shareWithProject).toBe(false)
    state = moveShareableDialogReducer(state, { type: 'opened' })
    expect(state.shareWithProject).toBe(true)
  })

  test('files in different places can go to any of them', () => {
    const mixed = withoutCurrentPlace({
      ...destinations,
      inbox: { isCurrent: true },
    })

    expect(
      getSelectableMoveValues(mixed, getFilteredMoveProjects(mixed, '')),
    ).toEqual([INBOX_VALUE, 'project-current', 'project-a', 'project-b'])
    expect(withoutCurrentPlace({ ...destinations, inbox: null }).inbox).toBe(
      null,
    )
  })

  test('asks about every file, and leaves the project out for Home', () => {
    expect(moveAudienceUrl(['a', 'b'], 'project-a')).toBe(
      '/api/shareables/move-audience?id=a&id=b&project=project-a',
    )
    expect(moveAudienceUrl(['a'], INBOX_VALUE)).toBe(
      '/api/shareables/move-audience?id=a',
    )
  })
})
