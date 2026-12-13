import { sql, type Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import { batchRows, runD1BatchWithResults } from '~/lib/d1-batch.server'
import { nowIso } from '~/lib/datetime'
import { displayName } from '~/lib/team-management'
import { heldShareable, openShareable } from '~/modules/access'
import { INBOX_CONTAINER_NAME } from '~/modules/organize'
import type { DB } from '~/types/db'
import {
  activeWorkspacePerson,
  openSkill,
  ownerOf,
  skillMaintainerRows,
  skillMaintainersOf,
  type OpenedSkill,
  type SkillMaintainers,
  type SkillPerson,
} from './skill-maintainers.server'

export type TransferSkillResult =
  | {
      kind: 'ok'
      changed: boolean
      previousOwner: SkillPerson
      keptPrevious: boolean
      skill: { id: string; name: string }
      maintainers: SkillMaintainers
    }
  | { kind: 'not-found' }
  | { kind: 'forbidden'; ownerName: string }
  | { kind: 'unknown-person' }
  | { kind: 'cannot-open'; person: SkillPerson }
  | { kind: 'bot-needs-project'; person: SkillPerson }

type Caller = { id: string; workspaceId: string }

export async function transferSkill(
  db: Kysely<DB>,
  user: Caller,
  skillId: string,
  input: { to: string; keepPrevious: boolean },
): Promise<TransferSkillResult> {
  const skill = await openSkill(db, user, skillId)
  if (!skill) return { kind: 'not-found' }
  const previousOwner = ownerOf(skill)
  if (!skill.can_manage)
    return { kind: 'forbidden', ownerName: displayName(previousOwner) }
  const person = await activeWorkspacePerson(db, skill.workspace_id, input.to)
  if (!person) return { kind: 'unknown-person' }
  if (person.id === previousOwner.id)
    return await transferred(db, user, skill, previousOwner, false, false)
  const at = nowIso()
  const opened = await openShareable(db, {
    shareableId: skill.id,
    viewerUserId: person.id,
    now: at,
  })
  if (opened.kind !== 'open') return { kind: 'cannot-open', person }
  const intoInbox = skill.place_kind === 'inbox'
  if (intoInbox && person.kind === 'bot')
    return { kind: 'bot-needs-project', person }
  const moved = batchRows<{ id: string }>(
    (
      await runD1BatchWithResults(
        db,
        ...transferQueries(db, {
          skill,
          from: previousOwner,
          to: person,
          actorId: user.id,
          keepPrevious: input.keepPrevious,
          intoInbox,
          at,
        }),
      )
    ).at(-1),
  )
  return await transferred(
    db,
    user,
    skill,
    previousOwner,
    moved.length > 0,
    moved.length > 0 && input.keepPrevious,
  )
}

async function transferred(
  db: Kysely<DB>,
  user: Caller,
  skill: OpenedSkill,
  previousOwner: SkillPerson,
  changed: boolean,
  keptPrevious: boolean,
): Promise<TransferSkillResult> {
  const [fresh, rows] = await Promise.all([
    openSkill(db, user, skill.id),
    skillMaintainerRows(db, skill.id).execute(),
  ])
  const governance = fresh ?? { ...skill, can_manage: 0 }
  return {
    kind: 'ok',
    changed,
    previousOwner,
    keptPrevious,
    skill: { id: skill.id, name: skill.skill_name ?? '' },
    maintainers: skillMaintainersOf(governance, rows),
  }
}

function transferQueries(
  db: Kysely<DB>,
  input: {
    skill: OpenedSkill
    from: SkillPerson
    to: SkillPerson
    actorId: string
    keepPrevious: boolean
    intoInbox: boolean
    at: string
  },
) {
  const { skill, from, to, at } = input
  const stillHeld = () =>
    heldShareable(db, {
      id: skill.id,
      ownerUserId: from.id,
      containerId: skill.container_id,
    })
  const recipientInbox = sql<string>`(SELECT id FROM artifact_containers WHERE workspace_id = ${skill.workspace_id} AND kind = 'inbox' AND owner_user_id = ${to.id})`
  const place = input.intoInbox
    ? recipientInbox
    : sql<string>`${skill.container_id}`
  return [
    db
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
          .selectFrom('users as recipient')
          .select([
            eb.val(nanoid()).as('id'),
            eb.val(skill.workspace_id).as('workspace_id'),
            eb.val(input.actorId).as('actor_user_id'),
            eb.val('skill.owner.transfer').as('type'),
            eb.val('user').as('subject_type'),
            'recipient.id as subject_id',
            sql<string>`json_object('name', ${skill.skill_name}, 'skill_id', ${skill.id}, 'from', ${from.email}, 'from_name', ${displayName(from)}, 'from_user_id', ${from.id}, 'to', recipient.email, 'kept_previous', json(${input.keepPrevious ? 'true' : 'false'}))`.as(
              'payload',
            ),
            eb.val(at).as('created_at'),
          ])
          .where('recipient.id', '=', to.id)
          .where(({ exists }) => exists(stillHeld())),
      ),
    ...(input.intoInbox
      ? [
          db
            .insertInto('artifact_containers')
            .columns([
              'id',
              'workspace_id',
              'kind',
              'owner_user_id',
              'created_by_id',
              'name',
              'created_at',
              'updated_at',
            ])
            .expression((eb) =>
              eb
                .selectFrom('users as recipient')
                .select([
                  eb.val(nanoid()).as('id'),
                  eb.val(skill.workspace_id).as('workspace_id'),
                  eb.val('inbox').as('kind'),
                  'recipient.id as owner_user_id',
                  'recipient.id as created_by_id',
                  eb.val(INBOX_CONTAINER_NAME).as('name'),
                  eb.val(at).as('created_at'),
                  eb.val(at).as('updated_at'),
                ])
                .where('recipient.id', '=', to.id)
                .where(({ exists }) => exists(stillHeld()))
                .where(({ not, exists }) =>
                  not(
                    exists(
                      eb
                        .selectFrom('artifact_containers as inbox')
                        .select('inbox.id')
                        .where('inbox.workspace_id', '=', skill.workspace_id)
                        .where('inbox.kind', '=', 'inbox')
                        .where('inbox.owner_user_id', '=', to.id),
                    ),
                  ),
                ),
            ),
        ]
      : []),
    db
      .updateTable('artifact_keys')
      .set({ owner_user_id: to.id, container_id: place, updated_at: at })
      .where('shareable_id', '=', skill.id)
      .where('owner_user_id', '=', from.id)
      .where('container_id', '=', skill.container_id)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('artifact_keys as taken')
              .select('taken.id')
              .where('taken.owner_user_id', '=', to.id)
              .where('taken.container_id', '=', place)
              .whereRef('taken.stable_key', '=', 'artifact_keys.stable_key'),
          ),
        ),
      )
      .where(({ exists }) => exists(stillHeld())),
    db
      .deleteFrom('artifact_keys')
      .where('shareable_id', '=', skill.id)
      .where('owner_user_id', '=', from.id)
      .where(({ exists }) => exists(stillHeld())),
    db
      .updateTable('skill_sources')
      .set({ follower_id: to.id })
      .where('shareable_id', '=', skill.id)
      .where(({ exists }) => exists(stillHeld())),
    ...(input.keepPrevious
      ? [
          db
            .insertInto('skill_maintainers')
            .columns([
              'skill_shareable_id',
              'user_id',
              'added_by_user_id',
              'added_at',
            ])
            .expression((eb) =>
              stillHeld().select([
                'shareables.owner_user_id as user_id',
                eb.val(input.actorId).as('added_by_user_id'),
                eb.val(at).as('added_at'),
              ]),
            )
            .onConflict((conflict) =>
              conflict.columns(['skill_shareable_id', 'user_id']).doNothing(),
            ),
        ]
      : []),
    db
      .deleteFrom('skill_maintainers')
      .where('skill_shareable_id', '=', skill.id)
      .where('user_id', '=', to.id)
      .where(({ exists }) => exists(stillHeld())),
    db
      .updateTable('access_requests')
      .set({ handler_user_id: to.id, updated_at: at })
      .where('shareable_id', '=', skill.id)
      .where('status', '=', 'pending')
      .where('handler_user_id', '=', from.id)
      .where(({ exists }) => exists(stillHeld())),
    db
      .updateTable('shareables')
      .set({ owner_user_id: to.id, container_id: place, updated_at: at })
      .where('id', '=', skill.id)
      .where('owner_user_id', '=', from.id)
      .where('container_id', '=', skill.container_id)
      .returning('id'),
  ]
}
