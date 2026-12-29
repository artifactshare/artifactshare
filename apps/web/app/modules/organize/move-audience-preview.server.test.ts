import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Visibility } from '~/lib/shareable-types'
import { openShareable, visibleVersionSql } from '~/modules/access'
import { commitDialogChanges } from '~/modules/sharing'
import { type FeedCursor, listFeedEvents } from '~/services/events.server'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import { previewMoveAudience } from './move-audience-preview.server'
import {
  type MoveDestination,
  moveShareableContainer,
} from './shareable-move.server'

const TS = '2026-06-03T00:00:00.000Z'
const person = (id: string, email = `${id}@example.com`) => ({
  id,
  workspaceId: 'ws',
  email,
  emailVerified: true,
})
const OWNER = person('owner')
const EVERYONE = [
  'owner',
  'admin',
  'creator',
  'ann',
  'bob',
  'carol',
  'removed',
  'guest',
]
const HOME = { type: 'inbox' } as const
const into = (projectId: string) => ({ type: 'project', projectId }) as const

let db: Kysely<DB>

beforeEach(async () => {
  ;({ db } = createMigratedInMemoryDb())
  await db
    .insertInto('workspaces')
    .values(
      [
        ['ws', 'example.com'],
        ['partner', 'partner.test'],
      ].map(([id, hd]) => ({
        id: id!,
        hd: hd!,
        name: id!,
        plan: 'team' as const,
        created_at: TS,
        storage_updated_at: TS,
      })),
    )
    .execute()
  await db
    .insertInto('users')
    .values(
      EVERYONE.map((id) => ({
        id,
        email: id === 'guest' ? 'guest@partner.test' : `${id}@example.com`,
        email_verified: 1,
        name: id,
        workspace_id: id === 'guest' ? 'partner' : 'ws',
        created_at: TS,
        updated_at: TS,
      })),
    )
    .execute()
  await db
    .insertInto('workspace_members')
    .values(
      EVERYONE.filter((id) => id !== 'guest').map((id) => ({
        workspace_id: 'ws',
        user_id: id,
        role: id === 'admin' ? ('admin' as const) : ('member' as const),
        status: id === 'removed' ? ('removed' as const) : ('active' as const),
        created_at: TS,
        updated_at: TS,
      })),
    )
    .execute()
  await db
    .insertInto('artifact_containers')
    .values([
      {
        id: 'home',
        workspace_id: 'ws',
        kind: 'inbox',
        base_visibility: 'private',
        name: 'Home',
        owner_user_id: 'owner',
        created_by_id: 'owner',
        created_at: TS,
        updated_at: TS,
      },
      ...(
        [
          ['team', 'private'],
          ['design', 'private'],
          ['partners', 'private'],
          ['company', 'workspace'],
          ['company-partners', 'workspace'],
        ] as const
      ).map(([id, base_visibility]) => ({
        id,
        workspace_id: 'ws',
        kind: 'project' as const,
        base_visibility,
        name: id,
        created_by_id: 'creator',
        created_at: TS,
        updated_at: TS,
      })),
    ])
    .execute()
  await addMembers('team', 'owner', 'ann', 'bob', 'removed')
  await addMembers('design', 'owner', 'bob', 'carol')
  await addMembers('partners', 'owner', 'ann', 'guest')
  await addMembers('company', 'owner')
  await addMembers('company-partners', 'owner', 'guest')
})

afterEach(() => db.destroy())

async function addMembers(projectId: string, ...ids: string[]) {
  await db
    .insertInto('project_share_defaults')
    .values(
      ids.map((id) => ({
        id: `${projectId}-${id}`,
        project_container_id: projectId,
        email: id.includes('@')
          ? id
          : id === 'guest'
            ? 'Guest@partner.test'
            : `${id}@example.com`,
        role: id === 'owner' ? ('contributor' as const) : ('viewer' as const),
        created_by_id: 'creator',
        created_at: TS,
        updated_at: TS,
      })),
    )
    .execute()
}

async function addFile(
  id: string,
  containerId: string,
  visibility: Visibility,
  grants: string[] = [],
  ownerId = 'owner',
) {
  await db
    .insertInto('shareables')
    .values({
      id,
      workspace_id: 'ws',
      owner_user_id: ownerId,
      container_id: containerId,
      name: id,
      artifact_kind: 'html_page',
      visibility,
      created_at: TS,
      updated_at: TS,
    })
    .execute()
  if (grants.length > 0)
    await db
      .insertInto('shareable_grants')
      .values(
        grants.map((email) => ({
          shareable_id: id,
          granted_email: email,
          granted_at: TS,
          granted_by: ownerId,
        })),
      )
      .execute()
}

async function preview(
  ids: string[],
  destination: MoveDestination,
  user = OWNER,
) {
  const result = await previewMoveAudience(db, user, ids, destination)
  if (result.kind !== 'ok') throw new Error(result.kind)
  return result
}

const names = (change: { people: { name: string | null }[] }) =>
  change.people.map(({ name }) => name).sort()

async function viewersOf(id: string) {
  const viewers: string[] = []
  for (const viewerUserId of EVERYONE) {
    const opened = await openShareable(db, {
      shareableId: id,
      viewerUserId,
      now: TS,
    })
    if (opened.kind === 'open') viewers.push(viewerUserId)
  }
  return viewers
}

describe('the preview matches who can open the file before and after', () => {
  const sources = [
    ['private in Home', 'home', 'private'],
    ['private in a project', 'team', 'private'],
    ['project file in a members-only project', 'team', 'project'],
    ['project file in a project with outsiders', 'partners', 'project'],
    ['project file in an everyone project', 'company', 'project'],
    [
      'project file in an everyone project with outsiders',
      'company-partners',
      'project',
    ],
    ['workspace file', 'team', 'workspace'],
  ] as const
  const destinations = [
    'home',
    'team',
    'design',
    'partners',
    'company',
    'company-partners',
  ]

  test.each(
    sources.flatMap(([name, from, visibility]) =>
      destinations.flatMap((to) =>
        [true, false].map(
          (share) => [name, from, visibility, to, share] as const,
        ),
      ),
    ),
  )('%s: %s (%s) to %s, share=%s', async (_n, from, visibility, to, share) => {
    await addFile('f', from, visibility, ['carol@example.com'])
    const destination = to === 'home' ? HOME : into(to)
    const predicted = await preview(['f'], destination)
    const before = await viewersOf('f')
    const moved = await moveShareableContainer(
      db,
      OWNER,
      'f',
      destination,
      null,
      {
        keepVisibility: !share,
      },
    )
    expect(moved.kind).toBe('ok')
    const after = await viewersOf('f')

    const changes = (share && predicted.share) || predicted.keep
    const gained = after.filter((id) => !before.includes(id))
    const lost = before.filter((id) => !after.includes(id))
    for (const [change, actual] of [
      [changes.gained, gained],
      [changes.lost, lost],
    ] as const) {
      expect(change.count).toBe(actual.length)
      expect(change.people.length + change.workspaceCount).toBe(change.count)
      expect(actual).toEqual(expect.arrayContaining(names(change)))
      expect(change.externalCount).toBe(actual.includes('guest') ? 1 : 0)
    }
    const opens =
      visibility === 'project' &&
      to.startsWith('company') &&
      !from.startsWith('company')
    expect(changes.opensToLaterMembers).toBe(opens)
    expect(changes.changedFiles).toBe(
      opens || gained.length + lost.length > 0 ? 1 : 0,
    )
  })
})

describe('previewMoveAudience', () => {
  test('people with their own share keep access and are not listed as losing it', async () => {
    await addFile('f', 'team', 'project', ['ann@example.com'])
    expect(names((await preview(['f'], HOME)).keep.lost)).toEqual([
      'admin',
      'bob',
      'creator',
    ])
  })

  test('marks outsiders, and invited people who have not signed in', async () => {
    await addMembers('partners', 'new@partner.test')
    await addFile('f', 'team', 'project')
    const { keep } = await preview(['f'], into('partners'))
    expect(keep.gained).toMatchObject({
      workspaceCount: 0,
      count: 2,
      externalCount: 2,
      people: [
        { email: 'guest@partner.test', name: 'guest', external: true },
        { email: 'new@partner.test', name: null, external: true },
      ],
    })
    expect(names(keep.lost)).toEqual(['bob'])
  })

  test('combines files from different places and counts the ones that change', async () => {
    await addFile('a', 'team', 'project')
    await addFile('b', 'design', 'project')
    await addFile('c', 'home', 'private')
    await addFile('d', 'partners', 'project')
    const result = await preview(['a', 'b', 'c', 'd'], into('partners'))
    expect(result).toMatchObject({
      alreadyThere: 1,
      share: null,
      keptPrivate: 'external-members',
      keep: { changedFiles: 2 },
    })
    expect(names(result.keep.gained)).toEqual(['ann', 'guest'])
    expect(names(result.keep.lost)).toEqual(['bob', 'carol'])
  })

  test('offers to share private files only where they can follow the project', async () => {
    await addFile('f', 'home', 'private')
    const members = await preview(['f'], into('design'))
    expect(members.keep.changedFiles).toBe(0)
    expect(names(members.share!.gained)).toEqual([
      'admin',
      'bob',
      'carol',
      'creator',
    ])
    expect(await preview(['f'], into('company'))).toMatchObject({
      share: null,
      keptPrivate: 'workspace-project',
    })
    expect(await preview(['f'], HOME)).toMatchObject({ alreadyThere: 1 })
  })

  test('says which moves notify Slack, and a muted move or share does not', async () => {
    await db
      .insertInto('container_slack_channels')
      .values({
        container_id: 'design',
        webhook_url: 'https://hooks.slack.test/design',
        channel_id: 'C1',
        channel_name: '#design',
        slack_team_id: 'T1',
        slack_team_name: 'Team',
        created_at: TS,
        updated_at: TS,
      })
      .execute()
    await addFile('private', 'home', 'private')
    await addFile('shared', 'team', 'project')
    await addFile('open', 'team', 'workspace')
    const slack = async (ids: string[], to = into('design')) =>
      (await preview(ids, to)).slack
    expect(await slack(['private'])).toEqual({
      channel: 'design',
      onKeep: false,
    })
    expect(await slack(['private', 'shared'])).toEqual({
      channel: 'design',
      onKeep: true,
    })
    expect(await slack(['open'])).toBeNull()
    expect(await slack(['private'], into('team'))).toBeNull()

    const queued = () =>
      db
        .selectFrom('slack_notification_outbox')
        .select(['shareable_id', 'container_id'])
        .execute()
    await moveShareableContainer(db, OWNER, 'private', into('design'), null, {
      slackNotify: false,
    })
    expect(await queued()).toEqual([])
    await moveShareableContainer(db, OWNER, 'shared', into('design'))
    expect(await queued()).toEqual([
      { shareable_id: 'shared', container_id: 'design' },
    ])

    await addFile('later', 'design', 'private')
    const share = (payload: Parameters<typeof commitDialogChanges>[3]) =>
      commitDialogChanges(db, { ...OWNER, hd: 'example.com' }, 'later', payload)
    await share({ visibility: 'project', slackNotify: false })
    await share({ visibility: 'private' })
    expect(await share({ visibility: 'project' })).toMatchObject({
      kind: 'ok',
      visibility: 'project',
    })
    expect(await queued()).toHaveLength(1)
  })

  test('each audience sees the versions from when it was let in, the owner all', async () => {
    const publish = async (...numbers: number[]) => {
      for (const number of numbers) {
        const id = `draft-v${number}`
        await db
          .insertInto('versions')
          .values({
            id,
            shareable_id: 'draft',
            artifact_kind: 'html_page',
            status: 'published',
            entrypoint_path: '/index.html',
            r2_key: id,
            size_bytes: 1,
            sha256: 'hash',
            created_by_id: 'owner',
            created_at: TS,
            published_at: TS,
          })
          .execute()
        await db
          .updateTable('shareables')
          .set({ current_version_id: id })
          .where('id', '=', 'draft')
          .execute()
      }
    }
    const seen = async (viewerUserId: string | null) =>
      (
        await db
          .selectFrom('versions')
          .select('number')
          .where(visibleVersionSql(viewerUserId))
          .orderBy('number')
          .execute()
      ).map((version) => version.number)
    const share = (payload: Parameters<typeof commitDialogChanges>[3]) =>
      commitDialogChanges(db, { ...OWNER, hd: 'example.com' }, 'draft', payload)

    await addFile('draft', 'team', 'private')
    await publish(1, 2)
    await db
      .insertInto('shareable_grants')
      .values({
        shareable_id: 'draft',
        granted_email: 'bob@example.com',
        granted_at: TS,
        granted_by: 'owner',
      })
      .execute()
    await publish(3)
    await share({ visibility: 'project' })
    await publish(4)
    await share({ visibility: 'workspace' })
    await publish(5)
    await share({ visibility: 'link' })

    expect(await seen('owner')).toEqual([1, 2, 3, 4, 5])
    expect(await seen('bob')).toEqual([2, 3, 4, 5])
    expect(await seen('ann')).toEqual([3, 4, 5])
    expect(await seen('carol')).toEqual([4, 5])
    expect(await seen('guest')).toEqual([5])
    expect(await seen(null)).toEqual([5])

    await share({ visibility: 'private' })
    await publish(6, 7)
    await moveShareableContainer(db, OWNER, 'draft', into('design'))
    expect(await seen('carol')).toEqual([7])
    expect(await seen('bob')).toEqual([2, 3, 4, 5, 6, 7])
  })

  test('a file shared from its first version keeps every version open', async () => {
    await addFile('open', 'home', 'workspace')
    expect(
      await db
        .selectFrom('shareables')
        .select([
          'project_from_version',
          'workspace_from_version',
          'link_from_version',
        ])
        .where('id', '=', 'open')
        .executeTakeFirst(),
    ).toEqual({
      project_from_version: 0,
      workspace_from_version: 0,
      link_from_version: null,
    })
  })

  test('the activity feed shows each first share once, by whoever shared it', async () => {
    const page = (as: typeof OWNER, targetRows: number, cursor?: FeedCursor) =>
      listFeedEvents(db, {
        user: as,
        slice: 'mine',
        timeZone: 'UTC',
        targetRows,
        maxRawEvents: 100,
        cursor,
      })
    const rows = async (as: typeof OWNER) =>
      (await page(as, 20)).rows.map((row) => [
        row.type,
        row.shareableId,
        row.actorName,
        row.containerId,
      ])
    await db
      .insertInto('project_members')
      .values({
        container_id: 'design',
        user_id: 'carol',
        joined_at: TS,
        last_seen_at: TS,
      })
      .execute()
    await addFile('later', 'design', 'private')
    await addFile('open', 'team', 'workspace')
    const share = (visibility: 'private' | 'project') =>
      commitDialogChanges(db, { ...OWNER, hd: 'example.com' }, 'later', {
        visibility,
      })
    expect(await rows(person('carol'))).toEqual([])
    await db
      .insertInto('activities')
      .values({
        id: 'created-later',
        workspace_id: 'ws',
        type: 'artifact_created',
        shareable_id: 'later',
        actor_user_id: 'owner',
        subject_id: 'v-later',
        created_at: TS,
      })
      .execute()
    await share('project')
    await share('private')
    expect(await rows(person('carol'))).toEqual([])
    await share('project')
    await moveShareableContainer(db, OWNER, 'open', into('design'))
    expect(await rows(person('carol'))).toEqual([
      ['project_shared', 'later', 'owner', 'design'],
    ])
    expect(await rows(OWNER)).toEqual([])

    await addFile('moved', 'team', 'project')
    await moveShareableContainer(db, person('admin'), 'moved', into('design'))
    expect(await rows(person('carol'))).toEqual([
      ['project_shared', 'moved', 'admin', 'design'],
      ['project_shared', 'later', 'owner', 'design'],
    ])
    expect(await rows(OWNER)).toEqual([
      ['project_shared', 'moved', 'admin', 'design'],
    ])
    const first = await page(person('carol'), 1)
    expect(first).toMatchObject({
      hasMore: true,
      rows: [{ shareableId: 'moved' }],
    })
    const second = await page(person('carol'), 1, first.nextCursor!)
    expect(second.rows.map((row) => row.shareableId)).toEqual(['later'])

    await addFile('batch', 'team', 'project')
    await moveShareableContainer(db, person('admin'), 'batch', into('design'))
    expect(
      (await page(person('carol'), 20)).rows.map((row) => [
        row.actorName,
        row.addCount,
      ]),
    ).toEqual([
      ['admin', 2],
      ['owner', null],
    ])
  })

  test('tells a collaborator that they lose access themselves', async () => {
    await db
      .updateTable('project_share_defaults')
      .set({ role: 'contributor' })
      .where('id', '=', 'team-ann')
      .execute()
    await addFile('f', 'team', 'project')
    const { lost } = (await preview(['f'], HOME, person('ann'))).keep
    expect(lost.people[0]).toMatchObject({ name: 'ann', isYou: true })
  })

  test('tells the mover even when everyone in the workspace loses access', async () => {
    await db
      .updateTable('artifact_containers')
      .set({ workspace_default_role: 'contributor' })
      .where('id', '=', 'company')
      .execute()
    await addFile('f', 'company', 'project')
    const { lost } = (await preview(['f'], HOME, person('ann'))).keep
    expect(lost.workspaceCount).toBeGreaterThan(0)
    expect(lost.people).toEqual([
      expect.objectContaining({ name: 'ann', isYou: true }),
    ])
  })

  test('counts, but does not name, members of a project the mover cannot view', async () => {
    await db
      .deleteFrom('project_share_defaults')
      .where('id', '=', 'team-owner')
      .execute()
    await addFile('f', 'team', 'project')
    const { lost } = (await preview(['f'], HOME)).keep
    expect(lost).toMatchObject({ count: 4, people: [] })
  })

  test('says nothing about files the caller cannot move, or a destination they cannot use', async () => {
    await addFile('f', 'team', 'project')
    expect(await preview(['f'], HOME, person('carol'))).toMatchObject({
      alreadyThere: 0,
      keep: { changedFiles: 0 },
    })
    expect(
      await previewMoveAudience(db, person('carol'), ['f'], into('partners')),
    ).toEqual({
      kind: 'invalid-destination',
    })
  })
})
