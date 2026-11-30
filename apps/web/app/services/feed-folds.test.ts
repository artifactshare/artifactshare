import { vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import { describe, expect, test } from 'vitest'
import { digestViewCounts, versionRuns } from './events.server'

const TZ = 'Asia/Tokyo'

describe('versionRuns', () => {
  const version = (versionNumber: number, actorId: string | null = 'u1') => ({
    shareableId: 's1',
    actorId,
    createdAt: '2026-11-30T03:00:00.000Z',
    versionNumber,
  })

  test('folds two or more consecutive versions of a day into one run', () => {
    const runs = versionRuns([version(3), version(4, 'u2'), version(5)], TZ)
    expect(runs.get('s1:2026-11-30')).toEqual({
      start: 3,
      end: 5,
      authors: new Set(['u1', 'u2']),
    })
  })

  test('leaves a single version or a run with a gap unfolded', () => {
    expect(versionRuns([version(3)], TZ).get('s1:2026-11-30')).toBeNull()
    expect(
      versionRuns([version(3), version(5)], TZ).get('s1:2026-11-30'),
    ).toBeNull()
  })
})

describe('digestViewCounts', () => {
  const view = (shareableId: string, actorId: string | null) => ({
    shareableId,
    ownerId: 'owner',
    title: shareableId.toUpperCase(),
    day: '2026-11-30',
    actorId,
  })

  test('counts distinct viewers, anonymous views, files, and the top three files of a day', () => {
    const counts = digestViewCounts([
      view('a', 'v1'),
      view('a', 'v2'),
      view('a', null),
      view('b', 'v1'),
      view('b', 'owner'),
      view('c', 'v3'),
      view('d', 'v3'),
      view('d', 'v4'),
    ])
    expect(counts.get('2026-11-30')).toEqual({
      unique: 4,
      anonymous: 2,
      files: 4,
      top: [
        { shareableId: 'a', title: 'A', count: 3 },
        { shareableId: 'b', title: 'B', count: 2 },
        { shareableId: 'd', title: 'D', count: 2 },
      ],
    })
  })
})
