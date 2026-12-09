import { describe, expect, test } from 'vitest'
import {
  availableVisibilitiesFor,
  defaultVisibilityFor,
  EDITABLE_VISIBILITIES,
  visibilityForNewArtifact,
} from './shareable-types'

// Which visibilities are offered is the policy; the order they are listed in
// belongs to the picker that renders them.
const offered = (values: readonly string[]) => {
  expect(new Set(values).size).toBe(values.length)
  return new Set(values)
}

describe('shareable visibility policy', () => {
  test('offers direct, project, workspace, and link sharing as editable visibility', () => {
    expect(offered([...EDITABLE_VISIBILITIES])).toEqual(
      new Set(['private', 'workspace', 'project', 'link']),
    )
  })

  test('inbox containers do not offer project sharing', () => {
    expect(offered(availableVisibilitiesFor(true))).toEqual(
      new Set(['private', 'workspace', 'link']),
    )
    expect(offered(availableVisibilitiesFor(false))).toEqual(
      new Set(['private', 'link']),
    )
    expect(defaultVisibilityFor(true)).toBe('workspace')
    expect(defaultVisibilityFor(false)).toBe('private')
  })

  test('project containers offer project sharing and default to it', () => {
    expect(offered(availableVisibilitiesFor(true, 'project'))).toEqual(
      new Set(['private', 'project', 'workspace', 'link']),
    )
    expect(offered(availableVisibilitiesFor(false, 'project'))).toEqual(
      new Set(['private', 'project', 'link']),
    )
    expect(defaultVisibilityFor(true, 'project')).toBe('project')
    expect(defaultVisibilityFor(false, 'project')).toBe('project')
  })

  test('a new artifact in a project keeps the project audience when people are named', () => {
    for (const isOrg of [true, false]) {
      expect(
        visibilityForNewArtifact({
          requested: undefined,
          grantedEmailCount: 2,
          isOrg,
          containerKind: 'project',
        }),
      ).toBe('project')
    }
  })

  test('a new unfiled artifact with named people is private to them', () => {
    expect(
      visibilityForNewArtifact({
        requested: undefined,
        grantedEmailCount: 1,
        isOrg: true,
        containerKind: 'inbox',
      }),
    ).toBe('private')
    expect(
      visibilityForNewArtifact({
        requested: null,
        grantedEmailCount: 0,
        isOrg: true,
        containerKind: 'inbox',
      }),
    ).toBe('workspace')
  })

  test('an explicit visibility wins over grants and the container', () => {
    expect(
      visibilityForNewArtifact({
        requested: 'private',
        grantedEmailCount: 1,
        isOrg: true,
        containerKind: 'project',
      }),
    ).toBe('private')
  })
})
