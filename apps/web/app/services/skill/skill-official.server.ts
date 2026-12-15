import { ArtifactIdSchema } from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import { MESSAGES, SUPPORTED_LOCALES } from '~/i18n/messages'
import { nowIso } from '~/lib/datetime'
import {
  officialStarterOf,
  SKILL_STARTERS,
  starterOfId,
  type SkillStarter,
  type SkillStarterId,
} from '~/lib/skill-starters'
import { isOrgWorkspace, type SessionUser } from '~/lib/user'
import { commitSharingChanges } from '~/modules/sharing'
import type { DB } from '~/types/db'
import type { SkillCatalog, SkillCatalogEntry } from './skill-catalog.server'
import {
  visibleSkills,
  type SkillCatalogViewer,
  type SkillDefaultChain,
  type SkillRef,
} from './skill-default-chain.server'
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

export type OfficialSkillRefusal =
  | { kind: 'self-upload-disabled' }
  | { kind: 'official-failed' }

export type EnsureOfficialSkillResult =
  | { kind: 'ok'; id: string; created: boolean }
  | OfficialSkillRefusal

export const SkillOrOfficialIdSchema = z.union([
  ArtifactIdSchema,
  z.enum(SKILL_STARTERS.map((starter) => starter.id) as [SkillStarterId]),
])

type WaitUntil = (promise: Promise<unknown>) => void

const isMyDefault = (entry: SkillCatalogEntry) =>
  entry.defaults.some((place) => place.kind === 'user')

function preferred(a: SkillCatalogEntry, b: SkillCatalogEntry) {
  return (
    Number(isMyDefault(b)) - Number(isMyDefault(a)) ||
    b.recentUserCount - a.recentUserCount ||
    b.madeCount - a.madeCount ||
    a.id.localeCompare(b.id)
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

type OfficialIds = ReadonlyMap<string, SkillStarterId>

export function officialIdsOf(
  entries: ReadonlyArray<{ id: string; official: SkillStarterId | null }>,
): OfficialIds {
  return new Map(
    entries.flatMap((entry) =>
      entry.official ? [[entry.id, entry.official] as const] : [],
    ),
  )
}

export async function officialIdsAmong(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  skillIds: ReadonlyArray<string>,
): Promise<OfficialIds> {
  if (skillIds.length === 0) return new Map()
  const rows = await visibleSkills(db, viewer, nowIso())
    .select(['shareables.id', 'skill_versions.source_url'])
    .where('shareables.id', 'in', [...new Set(skillIds)])
    .execute()
  return officialIdsOf(
    rows.map((row) => ({
      id: row.id,
      official: officialStarterOf(row.source_url)?.id ?? null,
    })),
  )
}

export function markOfficial<T extends SkillRef>(
  ref: T,
  officials: OfficialIds,
): T
export function markOfficial<T extends SkillRef>(
  ref: T | null,
  officials: OfficialIds,
): T | null
export function markOfficial<T extends SkillRef>(
  ref: T | null,
  officials: OfficialIds,
): T | null {
  if (ref === null) return null
  const official = officials.get(ref.id)
  return official ? { ...ref, official } : ref
}

export function markChainOfficial(
  chain: SkillDefaultChain,
  officials: OfficialIds,
): SkillDefaultChain {
  return {
    ...chain,
    project: markOfficial(chain.project, officials),
    user: markOfficial(chain.user, officials),
    workspace: markOfficial(chain.workspace, officials),
  }
}

export function chainSkillIds(chain: SkillDefaultChain): string[] {
  return [chain.project, chain.user, chain.workspace].flatMap((ref) =>
    ref ? [ref.id] : [],
  )
}

const normalized = (name: string) => name.normalize('NFKC').trim().toLowerCase()

export function officialStarterNamed(name: string): SkillStarter | undefined {
  const wanted = normalized(name)
  return SKILL_STARTERS.find((starter) =>
    [
      starter.id,
      ...SUPPORTED_LOCALES.flatMap((locale) => [
        MESSAGES[locale][starter.title],
        MESSAGES[locale][starter.short],
      ]),
    ].some((candidate) => normalized(candidate) === wanted),
  )
}

async function findOfficialSkill(
  db: Kysely<DB>,
  user: SessionUser,
  starter: SkillStarter,
): Promise<string | null> {
  const rows = await visibleSkills(db, { user, agent: null }, nowIso())
    .leftJoin('user_default_skills', (join) =>
      join
        .onRef('user_default_skills.skill_shareable_id', '=', 'shareables.id')
        .on('user_default_skills.user_id', '=', user.id)
        .on('user_default_skills.workspace_id', '=', user.workspaceId),
    )
    .select([
      'shareables.id',
      'skill_versions.source_url',
      'user_default_skills.user_id as default_of',
    ])
    .orderBy('shareables.id')
    .execute()
  const instances = rows.filter(
    (row) => officialStarterOf(row.source_url)?.id === starter.id,
  )
  const [chosen] = [
    ...instances.filter((row) => row.default_of !== null),
    ...instances,
  ]
  return chosen?.id ?? null
}

export async function ensureOfficialSkill(
  db: Kysely<DB>,
  user: SessionUser,
  starter: SkillStarter,
  waitUntil?: WaitUntil,
): Promise<EnsureOfficialSkillResult> {
  const found = await findOfficialSkill(db, user, starter)
  if (found) return { kind: 'ok', id: found, created: false }
  if (user.selfUploadEnabled !== true) return { kind: 'self-upload-disabled' }
  const published = await publishSkillFromSource(db, user, {
    source: starter.url,
    containerId: null,
    skillId: null,
    follow: true,
    ...(waitUntil ? { waitUntil } : {}),
  })
  if (published.kind !== 'ok') {
    const added = await findOfficialSkill(db, user, starter)
    if (added) return { kind: 'ok', id: added, created: false }
    console.warn('official_skill_add_failed', {
      starter: starter.id,
      kind: published.kind,
    })
    return { kind: 'official-failed' }
  }
  if (published.created && isOrgWorkspace(user))
    await commitSharingChanges(db, user, published.id, {
      visibility: 'workspace',
    })
  return { kind: 'ok', id: published.id, created: published.created }
}

export async function resolveSkillId(
  db: Kysely<DB>,
  user: SessionUser,
  skillId: string,
  waitUntil?: WaitUntil,
): Promise<EnsureOfficialSkillResult> {
  const starter = starterOfId(skillId)
  return starter
    ? await ensureOfficialSkill(db, user, starter, waitUntil)
    : { kind: 'ok', id: skillId, created: false }
}

export function outlastRequest<T>(
  work: Promise<T>,
  waitUntil: WaitUntil,
): Promise<T> {
  waitUntil(work.catch(() => undefined))
  return work
}
