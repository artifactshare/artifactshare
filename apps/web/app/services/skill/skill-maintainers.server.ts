import type { SkillMaintainersResponse } from '@artifactshare/contract'
import { sql, type Kysely, type SelectQueryBuilder } from 'kysely'
import { nanoid } from 'nanoid'
import { batchRows, runD1BatchWithResults } from '~/lib/d1-batch.server'
import { nowIso } from '~/lib/datetime'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { displayName, type TeamMember } from '~/lib/team-management'
import {
  openShareable,
  skillMaintainerManagerSql,
  userCanOpenShareableSql,
} from '~/modules/access'
import type { DB } from '~/types/db'

export type SkillPerson = {
  id: string
  name: string | null
  email: string
  kind: 'human' | 'bot'
}

export type SkillMaintainer = SkillPerson & { addedAt: string }

export type SkillMaintainers = {
  owner: SkillPerson
  maintainers: SkillMaintainer[]
  canManage: boolean
}

export type SkillMaintainerChange = { add: string } | { remove: string }

export type ChangeSkillMaintainersResult =
  | {
      kind: 'ok'
      changed: boolean
      person: SkillPerson | null
      skill: { id: string; name: string }
      maintainers: SkillMaintainers
    }
  | { kind: 'not-found' }
  | { kind: 'forbidden'; ownerName: string }
  | { kind: 'unknown-person' }
  | { kind: 'cannot-open'; person: SkillPerson }

type Caller = { id: string; workspaceId: string }

type Governance = {
  artifact_kind: string
  workspace_id: string
  owner_id: string
  owner_name: string | null
  owner_email: string
  owner_kind: 'human' | 'bot'
  can_manage: number
}

type MaintainerRow = SkillPerson & { workspace_id: string; added_at: string }

const CANDIDATE_LIMIT = 20

export function selectSkillGovernance(
  shareable: SelectQueryBuilder<DB, 'shareables', {}>,
  user: Caller,
) {
  return shareable
    .innerJoin(
      'users as skill_owner',
      'skill_owner.id',
      'shareables.owner_user_id',
    )
    .select([
      'shareables.artifact_kind',
      'shareables.workspace_id',
      'skill_owner.id as owner_id',
      'skill_owner.name as owner_name',
      'skill_owner.email as owner_email',
      'skill_owner.kind as owner_kind',
      sql<number>`${skillMaintainerManagerSql(user)}`.as('can_manage'),
    ])
}

export function skillMaintainerRows(db: Kysely<DB>, skillId: string) {
  return db
    .selectFrom('skill_maintainers')
    .innerJoin('users', 'users.id', 'skill_maintainers.user_id')
    .innerJoin('workspace_members', (join) =>
      join
        .onRef('workspace_members.user_id', '=', 'users.id')
        .onRef('workspace_members.workspace_id', '=', 'users.workspace_id'),
    )
    .select([
      'users.id',
      'users.name',
      'users.email',
      'users.kind',
      'users.workspace_id',
      'skill_maintainers.added_at',
    ])
    .where('skill_maintainers.skill_shareable_id', '=', skillId)
    .where('workspace_members.status', '=', 'active')
    .where('users.bot_stopped_at', 'is', null)
    .orderBy('skill_maintainers.added_at')
    .orderBy('users.id')
}

export function skillMaintainersOf(
  skill: Governance,
  rows: MaintainerRow[],
): SkillMaintainers {
  return {
    owner: ownerOf(skill),
    maintainers: rows
      .filter(
        (row) =>
          row.workspace_id === skill.workspace_id && row.id !== skill.owner_id,
      )
      .map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
        kind: row.kind,
        addedAt: row.added_at,
      })),
    canManage: Boolean(skill.can_manage),
  }
}

export function skillMaintainersBody(
  skill: { id: string; name: string },
  list: SkillMaintainers,
): SkillMaintainersResponse {
  return {
    skill,
    owner: list.owner,
    maintainers: list.maintainers.map(({ addedAt, ...person }) => ({
      ...person,
      added_at: addedAt,
    })),
    can_manage: list.canManage,
  }
}

export async function openSkill(db: Kysely<DB>, user: Caller, skillId: string) {
  const opened = await openShareable(
    db,
    { shareableId: skillId, viewerUserId: user.id, now: nowIso() },
    (shareable) =>
      selectSkillGovernance(shareable, user)
        .leftJoin(
          'skill_versions',
          'skill_versions.version_id',
          'shareables.current_version_id',
        )
        .innerJoin(
          'artifact_containers as place',
          'place.id',
          'shareables.container_id',
        )
        .select([
          'shareables.id',
          'shareables.container_id',
          'place.kind as place_kind',
          'skill_versions.name as skill_name',
        ]),
  )
  if (opened.kind !== 'open' || opened.shareable.artifact_kind !== 'skill')
    return null
  return opened.shareable
}

export type OpenedSkill = NonNullable<Awaited<ReturnType<typeof openSkill>>>

export function ownerOf(skill: Governance): SkillPerson {
  return {
    id: skill.owner_id,
    name: skill.owner_name,
    email: skill.owner_email,
    kind: skill.owner_kind,
  }
}

export function activeWorkspacePerson(
  db: Kysely<DB>,
  workspaceId: string,
  who: string,
): Promise<SkillPerson | undefined> {
  return db
    .selectFrom('users')
    .innerJoin('workspace_members', (join) =>
      join
        .onRef('workspace_members.user_id', '=', 'users.id')
        .on('workspace_members.workspace_id', '=', workspaceId),
    )
    .select(['users.id', 'users.name', 'users.email', 'users.kind'])
    .where('users.workspace_id', '=', workspaceId)
    .where('workspace_members.status', '=', 'active')
    .where('users.bot_stopped_at', 'is', null)
    .where(personMatches(who))
    .executeTakeFirst()
}

export async function listSkillMaintainers(
  db: Kysely<DB>,
  user: Caller,
  skillId: string,
): Promise<{
  skill: { id: string; name: string }
  maintainers: SkillMaintainers
} | null> {
  const [skill, rows] = await Promise.all([
    openSkill(db, user, skillId),
    skillMaintainerRows(db, skillId).execute(),
  ])
  if (!skill) return null
  return {
    skill: { id: skill.id, name: skill.skill_name ?? '' },
    maintainers: skillMaintainersOf(skill, rows),
  }
}

export async function changeSkillMaintainers(
  db: Kysely<DB>,
  user: Caller,
  skillId: string,
  change: SkillMaintainerChange,
): Promise<ChangeSkillMaintainersResult> {
  const skill = await openSkill(db, user, skillId)
  if (!skill) return { kind: 'not-found' }
  if (!skill.can_manage)
    return {
      kind: 'forbidden',
      ownerName: displayName({
        name: skill.owner_name,
        email: skill.owner_email,
      }),
    }
  const at = nowIso()
  const done =
    'add' in change
      ? await addMaintainer(db, user, skill, change.add, at)
      : await removeMaintainer(db, user, skill, change.remove, at)
  if (done.kind !== 'ok') return done
  const rows = await skillMaintainerRows(db, skill.id).execute()
  return {
    ...done,
    skill: { id: skill.id, name: skill.skill_name ?? '' },
    maintainers: skillMaintainersOf(skill, rows),
  }
}

type Changed = { kind: 'ok'; changed: boolean; person: SkillPerson | null }

async function addMaintainer(
  db: Kysely<DB>,
  user: Caller,
  skill: OpenedSkill,
  who: string,
  at: string,
): Promise<
  | Changed
  | { kind: 'unknown-person' }
  | { kind: 'cannot-open'; person: SkillPerson }
> {
  const person = await activeWorkspacePerson(db, skill.workspace_id, who)
  if (!person) return { kind: 'unknown-person' }
  if (person.id === skill.owner_id)
    return { kind: 'ok', changed: false, person }
  const opened = await openShareable(db, {
    shareableId: skill.id,
    viewerUserId: person.id,
    now: at,
  })
  if (opened.kind !== 'open') return { kind: 'cannot-open', person }
  const [, inserted] = await runD1BatchWithResults(
    db,
    maintainerAuditQuery(db, {
      type: 'skill.maintainer.add',
      actorId: user.id,
      skill,
      personId: person.id,
      at,
    }),
    db
      .insertInto('skill_maintainers')
      .values({
        skill_shareable_id: skill.id,
        user_id: person.id,
        added_by_user_id: user.id,
        added_at: at,
      })
      .onConflict((conflict) =>
        conflict.columns(['skill_shareable_id', 'user_id']).doNothing(),
      )
      .returning('user_id'),
  )
  return { kind: 'ok', changed: batchRows(inserted).length > 0, person }
}

async function removeMaintainer(
  db: Kysely<DB>,
  user: Caller,
  skill: OpenedSkill,
  who: string,
  at: string,
): Promise<Changed> {
  const person = await db
    .selectFrom('skill_maintainers')
    .innerJoin('users', 'users.id', 'skill_maintainers.user_id')
    .select(['users.id', 'users.name', 'users.email', 'users.kind'])
    .where('skill_maintainers.skill_shareable_id', '=', skill.id)
    .where(personMatches(who))
    .executeTakeFirst()
  if (!person) return { kind: 'ok', changed: false, person: null }
  const [, removed] = await runD1BatchWithResults(
    db,
    maintainerAuditQuery(db, {
      type: 'skill.maintainer.remove',
      actorId: user.id,
      skill,
      personId: person.id,
      at,
    }),
    db
      .deleteFrom('skill_maintainers')
      .where('skill_shareable_id', '=', skill.id)
      .where('user_id', '=', person.id)
      .returning('user_id'),
  )
  return { kind: 'ok', changed: batchRows(removed).length > 0, person }
}

function personMatches(who: string) {
  const value = who.trim()
  return value.includes('@')
    ? sql<boolean>`${lowerEmail('users.email')} = ${normalizeGrantEmail(value)}`
    : sql<boolean>`users.id = ${value}`
}

function maintainerAuditQuery(
  db: Kysely<DB>,
  input: {
    type: 'skill.maintainer.add' | 'skill.maintainer.remove'
    actorId: string
    skill: OpenedSkill
    personId: string
    at: string
  },
) {
  const row = db
    .selectFrom('skill_maintainers')
    .select('skill_maintainers.user_id')
    .where('skill_maintainers.skill_shareable_id', '=', input.skill.id)
    .where('skill_maintainers.user_id', '=', input.personId)
  return db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'actor_user_id',
      'type',
      'subject_type',
      'subject_id',
      'payload',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('users as maintainer')
        .select([
          eb.val(nanoid()).as('id'),
          eb.val(input.skill.workspace_id).as('workspace_id'),
          eb.val(input.actorId).as('actor_user_id'),
          eb.val(input.type).as('type'),
          eb.val('user').as('subject_type'),
          'maintainer.id as subject_id',
          sql<string>`json_object('name', ${input.skill.skill_name}, 'skill_id', ${input.skill.id})`.as(
            'payload',
          ),
          eb.val(input.at).as('created_at'),
        ])
        .where('maintainer.id', '=', input.personId)
        .where(
          input.type === 'skill.maintainer.add'
            ? eb.not(eb.exists(row))
            : eb.exists(row),
        ),
    )
}

export async function searchSkillCandidates(
  db: Kysely<DB>,
  user: Caller,
  skillId: string,
  query: string,
  role: 'maintainer' | 'owner',
): Promise<{ recipients: TeamMember[]; total: number } | null> {
  const skill = await openSkill(db, user, skillId)
  if (!skill?.can_manage) return null
  const needle = query.trim().toLowerCase()
  const base = db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .where('workspace_members.workspace_id', '=', skill.workspace_id)
    .where('workspace_members.status', '=', 'active')
    .where('users.workspace_id', '=', skill.workspace_id)
    .where('users.bot_stopped_at', 'is', null)
    .where('users.id', '<>', skill.owner_id)
    .$if(role === 'maintainer', (maintainers) =>
      maintainers
        .where('users.id', '<>', user.id)
        .where(({ exists, not, selectFrom }) =>
          not(
            exists(
              selectFrom('skill_maintainers')
                .select('skill_maintainers.user_id')
                .where('skill_maintainers.skill_shareable_id', '=', skill.id)
                .whereRef('skill_maintainers.user_id', '=', 'users.id'),
            ),
          ),
        ),
    )
    .$if(role === 'owner' && skill.place_kind === 'inbox', (people) =>
      people.where('users.kind', '=', 'human'),
    )
    .where(
      userCanOpenShareableSql({
        shareableId: skill.id,
        userId: sql.ref('users.id'),
        now: nowIso(),
      }),
    )
    .$if(needle !== '', (search) =>
      search.where(
        sql<boolean>`(instr(lower(users.email), ${needle}) > 0 OR instr(lower(coalesce(users.name, '')), ${needle}) > 0)`,
      ),
    )
  const [total, recipients] = await Promise.all([
    base
      .select(({ fn }) => fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow(),
    base
      .select([
        'users.id',
        'users.email',
        'users.name',
        'users.image',
        'users.kind',
      ])
      .orderBy('users.kind', 'desc')
      .orderBy('users.email')
      .limit(CANDIDATE_LIMIT)
      .execute(),
  ])
  return { recipients, total: Number(total.count) }
}
