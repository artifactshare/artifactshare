import { describe, expect, test } from 'vitest'
import { checkSkill, type SkillReadCandidate } from './skill-check'

const SHARED_AT = '2026-12-09T12:00:00.000Z'

const report = {
  skillId: 'skillReport1',
  name: 'weekly-report',
  versionId: 'report-v2',
  version: 2,
}
const reportV1 = { ...report, versionId: 'report-v1', version: 1 }
const memo = {
  skillId: 'skillMemo001',
  name: 'memo',
  versionId: 'memo-v1',
  version: 1,
}

function readAt(
  id: string,
  minutesBefore: number,
  skill: SkillReadCandidate['skill'],
  agentProfileId: string | null = null,
): SkillReadCandidate {
  return {
    id,
    agentProfileId,
    readAt: new Date(
      Date.parse(SHARED_AT) - minutesBefore * 60_000,
    ).toISOString(),
    skill,
  }
}

function check(
  reads: SkillReadCandidate[],
  expected: typeof report | null,
  options: { agentProfileId?: string; surface?: 'cli' | 'mcp' } = {},
) {
  return checkSkill({
    sharedAt: SHARED_AT,
    agentProfileId: options.agentProfileId ?? null,
    reads,
    expected,
    shared: {
      surface: options.surface ?? 'cli',
      artifactId: 'docAbc12345',
      versionId: 'doc-v7',
    },
  })
}

describe('checkSkill', () => {
  test('matches the latest read in the window against the default skill', () => {
    const result = check(
      [readAt('old', 90, memo), readAt('new', 5, report)],
      report,
    )
    expect(result.read?.id).toBe('new')
    expect(result.check).toMatchObject({
      status: 'match',
      used: { skill_id: 'skillReport1', name: 'weekly-report', version: 2 },
      expected: { skill_id: 'skillReport1', name: 'weekly-report', version: 2 },
    })
  })

  test('tells a CLI agent to re-read the default skill and update the same URL when it read another skill', () => {
    const result = check([readAt('r1', 10, memo)], report)
    expect(result.read?.id).toBe('r1')
    expect(result.check?.status).toBe('different_skill')
    expect(result.check?.used?.skill_id).toBe('skillMemo001')
    expect(result.check?.expected?.skill_id).toBe('skillReport1')
    expect(result.check?.message).toContain(
      'npx --yes @artifactshare/cli skill get skillReport1 --json',
    )
    expect(result.check?.message).toContain(
      'npx --yes @artifactshare/cli update docAbc12345 <path> --expected-version doc-v7 --json',
    )
  })

  test('tells an MCP agent to call get_skill and update_artifact', () => {
    const { check: result } = check([readAt('r1', 10, memo)], report, {
      surface: 'mcp',
    })
    expect(result?.message).toContain('get_skill (skill_id "skillReport1")')
    expect(result?.message).toContain('update_artifact (id "docAbc12345")')
    expect(result?.message).not.toContain('npx')
  })

  test('reports an older version of the default skill', () => {
    const result = check([readAt('r1', 10, reportV1)], report)
    expect(result.check).toMatchObject({
      status: 'older_version',
      used: { version: 1 },
      expected: { version: 2 },
    })
  })

  test('ignores reads older than two hours and reports the default as not read', () => {
    const result = check([readAt('stale', 121, report)], report)
    expect(result.read).toBeNull()
    expect(result.check).toMatchObject({
      status: 'not_read',
      expected: { skill_id: 'skillReport1', version: 2 },
    })
    expect(result.check).not.toHaveProperty('used')
  })

  test('keeps a read from just inside the window', () => {
    expect(check([readAt('edge', 120, report)], report).check?.status).toBe(
      'match',
    )
  })

  test('ignores a read recorded after the share', () => {
    expect(check([readAt('later', -1, report)], report).read).toBeNull()
  })

  test('records the read without a comparison when the destination has no default', () => {
    const result = check([readAt('r1', 10, memo)], null)
    expect(result.read?.id).toBe('r1')
    expect(result.check).toMatchObject({
      status: 'no_default',
      used: { skill_id: 'skillMemo001' },
    })
    expect(result.check).not.toHaveProperty('expected')
  })

  test('has nothing to say with no default and no read', () => {
    expect(check([], null)).toEqual({ read: null, check: null })
  })

  test("prefers the sharing agent's own read over a later read by someone else", () => {
    const reads = [
      readAt('mine', 30, report, 'agent-a'),
      readAt('theirs', 5, memo, 'agent-b'),
    ]
    expect(check(reads, report, { agentProfileId: 'agent-a' }).read?.id).toBe(
      'mine',
    )
    expect(check(reads, report, { agentProfileId: 'agent-c' }).read?.id).toBe(
      'theirs',
    )
    expect(check(reads, report).read?.id).toBe('theirs')
  })
})
