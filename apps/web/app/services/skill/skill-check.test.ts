import { describe, expect, test } from 'vitest'
import { checkSkill, type SkillChoice, type SkillDecision } from './skill-check'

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

function minutesBefore(minutes: number): string {
  return new Date(Date.parse(SHARED_AT) - minutes * 60_000).toISOString()
}

function readAt(
  id: string,
  minutes: number,
  skill: typeof report,
  agentProfileId: string | null = null,
  choice: SkillChoice = 'default',
): SkillDecision {
  return {
    kind: 'read',
    id,
    agentProfileId,
    at: minutesBefore(minutes),
    choice,
    skill,
  }
}

function declinedAt(id: string, minutes: number): SkillDecision {
  return {
    kind: 'declined',
    id,
    agentProfileId: null,
    at: minutesBefore(minutes),
  }
}

function check(
  decisions: SkillDecision[],
  expected: typeof report | null,
  options: {
    agentProfileId?: string
    surface?: 'cli' | 'mcp'
    from?: 'previous_version' | 'default'
  } = {},
) {
  return checkSkill({
    sharedAt: SHARED_AT,
    agentProfileId: options.agentProfileId ?? null,
    followed: null,
    ran: null,
    decisions,
    expected: expected && { skill: expected, from: options.from ?? 'default' },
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
    expect(result.used?.readId).toBe('new')
    expect(result.check).toMatchObject({
      status: 'match',
      used: { skill_id: 'skillReport1', name: 'weekly-report', version: 2 },
      expected: { skill_id: 'skillReport1', name: 'weekly-report', version: 2 },
    })
  })

  test('tells a CLI agent to re-read the default skill and update the same URL when it read another skill', () => {
    const result = check([readAt('r1', 10, memo)], report)
    expect(result.used?.readId).toBe('r1')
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
    expect(result.used).toBeNull()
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
    expect(check([readAt('later', -1, report)], report).used).toBeNull()
  })

  test('records the read without a comparison when the destination has no default', () => {
    const result = check([readAt('r1', 10, memo)], null)
    expect(result.used?.readId).toBe('r1')
    expect(result.check).toMatchObject({
      status: 'no_default',
      used: { skill_id: 'skillMemo001' },
    })
    expect(result.check).not.toHaveProperty('expected')
  })

  test('has nothing to say with no default and no read', () => {
    expect(check([], null)).toEqual({ used: null, check: null })
  })

  test("prefers the sharing agent's own read over a later read by someone else", () => {
    const reads = [
      readAt('mine', 30, report, 'agent-a'),
      readAt('theirs', 5, memo, 'agent-b'),
    ]
    expect(
      check(reads, report, { agentProfileId: 'agent-a' }).used?.readId,
    ).toBe('mine')
    expect(
      check(reads, report, { agentProfileId: 'agent-c' }).used?.readId,
    ).toBe('theirs')
    expect(check(reads, report).used?.readId).toBe('theirs')
  })

  test('takes a skill that was asked for as it is, without asking to rewrite', () => {
    const result = check([readAt('r1', 10, memo, null, 'chosen')], report)
    expect(result.used?.readId).toBe('r1')
    expect(result.check).toMatchObject({
      status: 'chosen',
      used: { skill_id: 'skillMemo001' },
      expected: { skill_id: 'skillReport1' },
    })
    expect(result.check?.message).not.toContain('Ask the user')
  })

  test('records nothing and says nothing after the user asked for no skill', () => {
    expect(
      check([readAt('r1', 30, report), declinedAt('d1', 10)], report),
    ).toEqual({ used: null, check: null })
  })

  test('a read after the instruction for no skill is followed again', () => {
    expect(
      check([declinedAt('d1', 30), readAt('r1', 10, report)], report).check
        ?.status,
    ).toBe('match')
  })

  test("names the file's previous version when the default it read is not the skill to keep", () => {
    const result = check([readAt('r1', 10, memo)], report, {
      from: 'previous_version',
    })
    expect(result.check?.status).toBe('different_skill')
    expect(result.check?.message).toContain(
      "the skill this file's previous version followed",
    )
  })

  test('an instruction for no skill given in the same millisecond as a read wins', () => {
    expect(
      check([readAt('r1', 10, report), declinedAt('d1', 10)], report),
    ).toEqual({ used: null, check: null })
  })
})
