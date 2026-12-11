import type { SkillCheck } from '@artifactshare/contract'

export const SKILL_READ_WINDOW_MS = 2 * 60 * 60 * 1000

type SkillVersionRef = {
  skillId: string
  name: string
  versionId: string
  version: number
}

export type SkillReadCandidate = {
  id: string
  agentProfileId: string | null
  readAt: string
  skill: SkillVersionRef
}

type Comparison =
  | {
      status: 'match' | 'different_skill' | 'older_version'
      used: SkillVersionRef
      expected: SkillVersionRef
    }
  | { status: 'not_read'; expected: SkillVersionRef }
  | { status: 'no_default'; used: SkillVersionRef }

type SharedVersion = {
  surface: 'cli' | 'mcp'
  artifactId: string
  versionId: string
}

export function checkSkill(input: {
  sharedAt: string
  agentProfileId: string | null
  reads: ReadonlyArray<SkillReadCandidate>
  expected: SkillVersionRef | null
  shared: SharedVersion
}): { read: SkillReadCandidate | null; check: SkillCheck | null } {
  const read = matchRead(input.reads, input.sharedAt, input.agentProfileId)
  const comparison = compare(read?.skill ?? null, input.expected)
  return {
    read,
    check: comparison && {
      status: comparison.status,
      ...('used' in comparison ? { used: wire(comparison.used) } : {}),
      ...('expected' in comparison
        ? { expected: wire(comparison.expected) }
        : {}),
      message: message(comparison, input.shared),
    },
  }
}

function matchRead(
  reads: ReadonlyArray<SkillReadCandidate>,
  sharedAt: string,
  agentProfileId: string | null,
): SkillReadCandidate | null {
  const end = Date.parse(sharedAt)
  const recent = reads
    .filter((read) => {
      const at = Date.parse(read.readAt)
      return at <= end && end - at <= SKILL_READ_WINDOW_MS
    })
    .sort((a, b) => Date.parse(b.readAt) - Date.parse(a.readAt))
  return (
    recent.find(
      (read) =>
        agentProfileId !== null && read.agentProfileId === agentProfileId,
    ) ??
    recent[0] ??
    null
  )
}

function compare(
  used: SkillVersionRef | null,
  expected: SkillVersionRef | null,
): Comparison | null {
  if (used === null)
    return expected === null ? null : { status: 'not_read', expected }
  if (expected === null) return { status: 'no_default', used }
  const status =
    used.skillId !== expected.skillId
      ? 'different_skill'
      : used.versionId !== expected.versionId
        ? 'older_version'
        : 'match'
  return { status, used, expected }
}

function wire(skill: SkillVersionRef) {
  return { skill_id: skill.skillId, name: skill.name, version: skill.version }
}

function message(comparison: Comparison, shared: SharedVersion): string {
  switch (comparison.status) {
    case 'match':
      return `This version followed ${label(comparison.used)}, the destination's default skill. ${otherSkill(shared)}`
    case 'no_default':
      return `This version followed ${label(comparison.used)}. The destination has no default skill to compare with. ${otherSkill(shared)}`
    case 'different_skill':
      return `This version followed ${label(comparison.used)}, not the destination's default skill ${label(comparison.expected)}. Ask the user whether to rewrite it with ${comparison.expected.name}. ${redo(comparison.expected, shared)}`
    case 'older_version':
      return `This version followed ${label(comparison.used)}, but the destination's default skill is now at v${comparison.expected.version}. Ask the user whether to rewrite it with v${comparison.expected.version}. ${redo(comparison.expected, shared)}`
    case 'not_read':
      return `No skill was read in the 2 hours before this share, but the destination's default skill is ${label(comparison.expected)}. Ask the user whether to rewrite it following that skill. ${redo(comparison.expected, shared)}`
  }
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
    ? `If the user wants it rewritten with another skill, read that skill with \`skill get\` and update this file at the same URL; to rewrite it without any skill, update it with \`--without-skill\`.`
    : `If the user wants it rewritten with another skill, read that skill with get_skill and call update_artifact (id "${shared.artifactId}"); to rewrite it without any skill, call update_artifact with without_skill true.`
}
