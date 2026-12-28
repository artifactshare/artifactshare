import type { SkillCheck } from '@artifactshare/contract'

export const SKILL_READ_WINDOW_MS = 2 * 60 * 60 * 1000

type SkillVersionRef = {
  skillId: string
  name: string
  versionId: string
  version: number
}

export type SkillChoice = 'default' | 'chosen'

export type SkillDecision = {
  id: string
  agentProfileId: string | null
  at: string
} & (
  | { kind: 'read'; choice: SkillChoice; skill: SkillVersionRef }
  | { kind: 'declined' }
)

type SkillRead = Extract<SkillDecision, { kind: 'read' }>
type FollowedSkill = {
  readId: string | null
  choice: SkillChoice
  skill: SkillVersionRef
}

export type ExpectedSkill = {
  skill: SkillVersionRef
  from: 'previous_version' | 'default'
}

type Comparison =
  | {
      status: 'match' | 'different_skill' | 'older_version'
      used: SkillVersionRef
      expected: ExpectedSkill
    }
  | { status: 'chosen'; used: SkillVersionRef; expected: ExpectedSkill | null }
  | { status: 'not_read'; expected: ExpectedSkill }
  | { status: 'no_default'; used: SkillVersionRef }

type SharedVersion = {
  surface: 'cli' | 'mcp'
  artifactId: string
  versionId: string
}

export function checkSkill(input: {
  sharedAt: string
  agentProfileId: string | null
  followed: string | null
  ran: SkillVersionRef | null
  decisions: ReadonlyArray<SkillDecision>
  expected: ExpectedSkill | null
  shared: SharedVersion
}): { used: FollowedSkill | null; check: SkillCheck | null } {
  const decision =
    input.followed === null
      ? latestDecision(input.decisions, input.sharedAt, input.agentProfileId)
      : latestReadOf(input.decisions, input.followed)
  if (input.ran === null && decision?.kind === 'declined')
    return { used: null, check: null }
  const used = input.ran
    ? followedByRun(input.decisions, input.ran)
    : decision?.kind === 'read'
      ? { readId: decision.id, choice: decision.choice, skill: decision.skill }
      : null
  const comparison = compare(used, input.expected)
  return {
    used,
    check: comparison && {
      status: comparison.status,
      ...('used' in comparison ? { used: wire(comparison.used) } : {}),
      ...('expected' in comparison && comparison.expected
        ? { expected: wire(comparison.expected.skill) }
        : {}),
      message: message(comparison, input.shared),
    },
  }
}

function followedByRun(
  decisions: ReadonlyArray<SkillDecision>,
  ran: SkillVersionRef,
): FollowedSkill {
  const read = latestReadOf(
    decisions.filter(
      (decision) =>
        decision.kind === 'read' && decision.skill.versionId === ran.versionId,
    ),
    ran.skillId,
  )
  return {
    readId: read?.id ?? null,
    choice: read?.choice ?? 'default',
    skill: ran,
  }
}

function latestReadOf(
  decisions: ReadonlyArray<SkillDecision>,
  followed: string,
): SkillRead | null {
  return (
    decisions
      .filter((decision) => decision.kind === 'read')
      .filter(
        ({ skill }) => skill.skillId === followed || skill.name === followed,
      )
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null
  )
}

function latestDecision(
  decisions: ReadonlyArray<SkillDecision>,
  sharedAt: string,
  agentProfileId: string | null,
): SkillDecision | null {
  const end = Date.parse(sharedAt)
  const recent = decisions
    .filter((decision) => {
      const at = Date.parse(decision.at)
      return at <= end && end - at <= SKILL_READ_WINDOW_MS
    })
    .sort(
      (a, b) =>
        Date.parse(b.at) - Date.parse(a.at) ||
        Number(b.kind === 'declined') - Number(a.kind === 'declined'),
    )
  return (
    recent.find(
      (decision) =>
        agentProfileId !== null && decision.agentProfileId === agentProfileId,
    ) ??
    recent[0] ??
    null
  )
}

function compare(
  read: FollowedSkill | null,
  expected: ExpectedSkill | null,
): Comparison | null {
  if (read === null)
    return expected === null ? null : { status: 'not_read', expected }
  if (expected === null)
    return read.choice === 'chosen'
      ? { status: 'chosen', used: read.skill, expected }
      : { status: 'no_default', used: read.skill }
  if (
    read.choice === 'chosen' &&
    read.skill.versionId !== expected.skill.versionId
  )
    return { status: 'chosen', used: read.skill, expected }
  const status =
    read.skill.skillId !== expected.skill.skillId
      ? 'different_skill'
      : read.skill.versionId !== expected.skill.versionId
        ? 'older_version'
        : 'match'
  return { status, used: read.skill, expected }
}

function wire(skill: SkillVersionRef) {
  return { skill_id: skill.skillId, name: skill.name, version: skill.version }
}

function message(comparison: Comparison, shared: SharedVersion): string {
  switch (comparison.status) {
    case 'match':
      return `This version followed ${label(comparison.used)}, ${whose(comparison.expected)}. ${otherSkill(shared)}`
    case 'chosen':
      return `This version followed ${label(comparison.used)}, the skill that was asked for. ${otherSkill(shared)}`
    case 'no_default':
      return `This version followed ${label(comparison.used)}. The destination has no default skill to compare with. ${otherSkill(shared)}`
    case 'different_skill':
      return `This version followed ${label(comparison.used)}, but ${label(comparison.expected.skill)} is ${whose(comparison.expected)}. Ask the user whether to rewrite it with ${comparison.expected.skill.name}. ${redo(comparison.expected.skill, shared)}`
    case 'older_version':
      return `This version followed ${label(comparison.used)}, but ${whose(comparison.expected)} is now at v${comparison.expected.skill.version}. Ask the user whether to rewrite it with v${comparison.expected.skill.version}. ${redo(comparison.expected.skill, shared)}`
    case 'not_read':
      return `No skill read was found for this version, but ${whose(comparison.expected)} is ${label(comparison.expected.skill)}. Ask the user whether to rewrite it following that skill. ${redo(comparison.expected.skill, shared)}`
  }
}

function whose(expected: ExpectedSkill): string {
  return expected.from === 'previous_version'
    ? "the skill this file's previous version followed"
    : "the destination's default skill"
}

function label(skill: SkillVersionRef): string {
  return `${skill.name} v${skill.version}`
}

function redo(expected: SkillVersionRef, shared: SharedVersion): string {
  return shared.surface === 'cli'
    ? `If so, read it with \`npx --yes @artifactshare/cli skill get ${expected.skillId} --json\`, then replace this version at the same URL with \`npx --yes @artifactshare/cli update ${shared.artifactId} <path> --expected-version ${shared.versionId} --json\`.`
    : `If so, read it with get_skill (skill_id "${expected.skillId}"), then replace this version at the same URL with update_artifact (id "${shared.artifactId}").`
}

function otherSkill(shared: SharedVersion): string {
  return shared.surface === 'cli'
    ? `If the user wants it rewritten with another skill, read that skill with \`skill get --name\` and update this file at the same URL; to rewrite it without any skill, run \`skill get --none\` first.`
    : `If the user wants it rewritten with another skill, read that skill with get_skill (name) and call update_artifact (id "${shared.artifactId}"); to rewrite it without any skill, call get_skill with none true first.`
}
