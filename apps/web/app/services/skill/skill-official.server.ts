import type { Kysely } from 'kysely'
import {
  SKILL_STARTERS,
  type SkillStarter,
  type SkillStarterId,
} from '~/lib/skill-starters'
import { isOrgWorkspace, type SessionUser } from '~/lib/user'
import { commitSharingChanges } from '~/modules/sharing'
import type { DB } from '~/types/db'
import {
  skillCatalog,
  type SkillCatalog,
  type SkillCatalogEntry,
} from './skill-catalog.server'
import type { SkillRef } from './skill-default-chain.server'
import {
  setDefaultSkill,
  type SetDefaultSkillResult,
} from './skill-defaults.server'
import { publishSkillFromSource } from './skill-source.server'

export type OfficialSkill = {
  starter: SkillStarterId
  instance: SkillRef | null
  myDefault: boolean
}

export type OfficialSkills = {
  officials: OfficialSkill[]
  others: SkillCatalogEntry[]
}

export type ChooseOfficialSkillResult =
  | { kind: 'ok'; id: string; created: boolean }
  | { kind: 'self-upload-disabled' }
  | { kind: 'official-failed' }
  | Exclude<SetDefaultSkillResult, { kind: 'ok' }>

const isMyDefault = (entry: SkillCatalogEntry) =>
  entry.defaults.some((place) => place.kind === 'user')

function preferred(a: SkillCatalogEntry, b: SkillCatalogEntry) {
  return (
    Number(isMyDefault(b)) - Number(isMyDefault(a)) ||
    b.recentUserCount - a.recentUserCount ||
    b.madeCount - a.madeCount
  )
}

export function officialSkillsOf(catalog: SkillCatalog): OfficialSkills {
  const officials = SKILL_STARTERS.map((starter): OfficialSkill => {
    const [chosen] = catalog.skills
      .filter((entry) => entry.official === starter.id)
      .sort(preferred)
    return {
      starter: starter.id,
      instance: chosen
        ? { id: chosen.id, name: chosen.name, title: chosen.title }
        : null,
      myDefault: chosen ? isMyDefault(chosen) : false,
    }
  })
  return {
    officials,
    others: catalog.skills.filter((entry) => entry.official === null),
  }
}

export async function chooseOfficialSkill(
  db: Kysely<DB>,
  user: SessionUser,
  starter: SkillStarter,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<ChooseOfficialSkillResult> {
  const { officials } = officialSkillsOf(
    await skillCatalog(db, { user, agent: null }),
  )
  const found = officials.find(
    (official) => official.starter === starter.id,
  )?.instance
  const instance = found
    ? { kind: 'ok' as const, id: found.id, created: false }
    : await addOfficialSkill(db, user, starter, waitUntil)
  if (instance.kind !== 'ok') return instance
  const saved = await setDefaultSkill(db, user, {
    projectId: null,
    skillId: instance.id,
  })
  return saved.kind === 'ok' ? instance : saved
}

async function addOfficialSkill(
  db: Kysely<DB>,
  user: SessionUser,
  starter: SkillStarter,
  waitUntil: (promise: Promise<unknown>) => void,
) {
  if (user.selfUploadEnabled !== true)
    return { kind: 'self-upload-disabled' as const }
  const published = await publishSkillFromSource(db, user, {
    source: starter.url,
    containerId: null,
    skillId: null,
    follow: true,
    waitUntil,
  })
  if (published.kind !== 'ok') return { kind: 'official-failed' as const }
  if (isOrgWorkspace(user))
    await commitSharingChanges(db, user, published.id, {
      visibility: 'workspace',
    })
  return { kind: 'ok' as const, id: published.id, created: true }
}
