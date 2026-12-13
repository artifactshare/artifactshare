import type {
  SkillAtPlace,
  SkillPostBlock,
  SkillSourceCheck,
} from '~/lib/skill-source-form'

type Found = Extract<SkillSourceCheck, { ok: true }>
type Follow = 'follow' | 'pin'

export type SkillPublishPlan = {
  at: SkillAtPlace | null
  submit: 'post' | 'version' | 'source' | null
  openId: string | null
  blocked: SkillPostBlock | null
  followDefault: Follow
  currentFollow: Follow | null
}

function followOf(follows: boolean): Follow {
  return follows ? 'follow' : 'pin'
}

export function skillPublishPlan(
  found: Found,
  place: string,
): SkillPublishPlan {
  const at = found.existing[place] ?? null
  const own = at?.own ?? null
  const currentFollow =
    own?.follows === null || own?.follows === undefined
      ? null
      : followOf(own.follows)
  const base = {
    at,
    blocked: null,
    followDefault: found.skill.source.commit
      ? 'pin'
      : (currentFollow ?? followOf(found.followsByDefault)),
    currentFollow,
  } as const
  if (own && !own.sameFiles) return { ...base, submit: 'version', openId: null }
  if (own && own.sourceChanges)
    return { ...base, submit: 'source', openId: null }
  if (own) return { ...base, submit: null, openId: own.id }
  if (at?.moved) return { ...base, submit: null, openId: at.moved.id }
  if (at?.blocked)
    return { ...base, submit: null, openId: null, blocked: at.blocked }
  return { ...base, submit: 'post', openId: null }
}
