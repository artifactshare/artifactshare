import type { KeptPrivateReason } from './move-audience'

export type AudiencePerson = {
  email: string
  name: string | null
  isYou: boolean
  external: boolean
}

export type AudienceChange = {
  count: number
  externalCount: number
  workspaceCount: number
  people: AudiencePerson[]
}

export type MoveAudienceChanges = {
  changedFiles: number
  opensToLaterMembers: boolean
  gained: AudienceChange
  lost: AudienceChange
}

export type MoveAudiencePreview = {
  alreadyThere: number
  keep: MoveAudienceChanges
  share: MoveAudienceChanges | null
  slack: { channel: string; onKeep: boolean } | null
  keptPrivate: Exclude<KeptPrivateReason, 'requested'> | null
}

export type ProjectAudience = {
  everyone: boolean
  people: ReadonlyMap<string, AudienceMember>
  visibleToMover: boolean
}

export type AudienceMember = {
  email: string
  name: string | null
  external: boolean
  inWorkspace: boolean
}

export type FileMove = {
  from: ProjectAudience | null
  to: ProjectAudience | null
  alwaysAllowed: ReadonlySet<string>
}

type Change = AudienceMember & { named: boolean; viaWorkspace: boolean }

function covers(audience: ProjectAudience | null, member: AudienceMember) {
  if (!audience) return false
  return (
    audience.people.has(member.email) ||
    (audience.everyone && member.inWorkspace)
  )
}

function addDifference(
  changes: Map<string, Change>,
  audience: ProjectAudience | null,
  other: ProjectAudience | null,
  alwaysAllowed: ReadonlySet<string>,
): boolean {
  if (!audience) return false
  let changed = false
  for (const member of audience.people.values()) {
    if (alwaysAllowed.has(member.email) || covers(other, member)) continue
    changed = true
    const earlier = changes.get(member.email)
    changes.set(member.email, {
      ...member,
      named: audience.visibleToMover || earlier?.named === true,
      viaWorkspace:
        (audience.everyone && member.inWorkspace) ||
        earlier?.viaWorkspace === true,
    })
  }
  return changed
}

function toChange(
  changes: ReadonlyMap<string, Change>,
  moverEmail: string,
): AudienceChange {
  const members = [...changes.values()]
  const isYou = (member: Change) => member.email === moverEmail
  return {
    count: members.length,
    externalCount: members.filter((member) => member.external).length,
    workspaceCount: members.filter(
      (member) => member.viaWorkspace && !isYou(member),
    ).length,
    people: members
      .filter(
        (member) => isYou(member) || (member.named && !member.viaWorkspace),
      )
      .map((member) => ({
        email: member.email,
        name: member.name,
        isYou: isYou(member),
        external: member.external,
      }))
      .sort(
        (a, b) =>
          Number(b.isYou) - Number(a.isYou) ||
          Number(b.external) - Number(a.external) ||
          a.email.localeCompare(b.email),
      ),
  }
}

export function moveAudienceChanges(
  moves: readonly FileMove[],
  moverEmail: string,
): MoveAudienceChanges {
  const gained = new Map<string, Change>()
  const lost = new Map<string, Change>()
  let changedFiles = 0
  let opensToLaterMembers = false
  for (const { from, to, alwaysAllowed } of moves) {
    const gains = addDifference(gained, to, from, alwaysAllowed)
    const loses = addDifference(lost, from, to, alwaysAllowed)
    const opens = to?.everyone === true && !from?.everyone
    if (gains || loses || opens) changedFiles += 1
    if (opens) opensToLaterMembers = true
  }
  return {
    changedFiles,
    opensToLaterMembers,
    gained: toChange(gained, moverEmail),
    lost: toChange(lost, moverEmail),
  }
}
