import type { ProjectBaseVisibility, Visibility } from './shareable-types'

export type KeptPrivateReason =
  | 'workspace-project'
  | 'external-members'
  | 'requested'

export type MoveAudienceOutcome =
  | { kind: 'unchanged' }
  | { kind: 'adopted-project'; from: 'private' }
  | { kind: 'kept-private'; reason: KeptPrivateReason }

export type ProjectAudienceFacts = {
  baseVisibility: ProjectBaseVisibility
  externalCount: number
}

export function projectAudienceBlocker(
  project: ProjectAudienceFacts,
): Exclude<KeptPrivateReason, 'requested'> | null {
  if (project.baseVisibility === 'workspace') return 'workspace-project'
  if (project.externalCount > 0) return 'external-members'
  return null
}

export function moveAudienceOutcome(move: {
  eligible: boolean
  callerSetVisibility: boolean
  after: Visibility
  destination: ProjectAudienceFacts
}): MoveAudienceOutcome {
  if (!move.eligible) return { kind: 'unchanged' }
  if (move.after === 'project' && !move.callerSetVisibility)
    return { kind: 'adopted-project', from: 'private' }
  if (move.after !== 'private') return { kind: 'unchanged' }
  if (move.callerSetVisibility)
    return { kind: 'kept-private', reason: 'requested' }
  const reason = projectAudienceBlocker(move.destination)
  return reason ? { kind: 'kept-private', reason } : { kind: 'unchanged' }
}
