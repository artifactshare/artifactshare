import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { projectPlacementBrowserFixture } from '~/test/project-placement-browser-fixture'
import type { DB } from '~/types/db'

// moveShareableContainer / listMoveDestinations never touch the Workers env, but
// the module imports it at load time, so a bare env keeps the import resolvable.
vi.mock('cloudflare:workers', () => ({ env: {} }))

import {
  listMoveDestinations,
  moveShareableContainer,
} from './shareable-move.server'
import { openShareable } from '~/modules/access'

const TS = '2026-06-03T00:00:00.000Z'
const OWNER = {
  id: 'u-owner',
  workspaceId: 'ws-a',
  email: 'owner@example.com',
  emailVerified: true,
}
const OTHER = {
  id: 'u-other',
  workspaceId: 'ws-a',
  email: 'other@example.com',
  emailVerified: true,
}
const ADMIN = {
  id: 'u-admin',
  workspaceId: 'ws-a',
  email: 'admin@example.com',
}

test('browser move fixture filters real destinations and retains its authorized control', async () => {
  for (const allowOther of [false, true]) {
    const result = await projectPlacementBrowserFixture(allowOther)
    if (result.kind !== 'ok') throw new Error('missing destinations')
    expect(
      result.projects.map((destination) => destination.containerId).sort(),
    ).toEqual(allowOther ? ['allowed', 'unavailable'] : ['allowed'])
  }
})

describe('moveShareableContainer', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seed(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  test.each([OWNER, ADMIN])(
    'denies unknown authority for owner or admin $id without moving',
    async (actor) => {
      const before = await db.selectFrom('shareables').selectAll().execute()
      expect(
        await moveShareableContainer(
          db,
          actor,
          's1',
          { type: 'project', projectId: 'project-a' },
          { kind: 'unknown' } as unknown as CliAuthority,
        ),
      ).toEqual({ kind: 'not-found' })
      expect(await db.selectFrom('shareables').selectAll().execute()).toEqual(
        before,
      )
    },
  )

  test('source ownership does not expose or authorize another member’s private destination', async () => {
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'private', created_by_id: OTHER.id })
      .where('id', '=', 'project-c')
      .execute()
    const listed = await listMoveDestinations(db, OWNER, 's1')
    if (listed.kind !== 'ok') throw new Error('expected destinations')
    expect(listed.projects.map((p) => p.containerId)).toContain('project-a')
    expect(listed.projects.map((p) => p.containerId)).not.toContain('project-c')
    expect(
      await moveShareableContainer(db, OWNER, 's1', {
        type: 'project',
        projectId: 'project-c',
      }),
    ).toEqual(
      await moveShareableContainer(db, OWNER, 's1', {
        type: 'project',
        projectId: 'unknown',
      }),
    )
    expect(await containerOf(db, 's1')).toBe('inbox-owner')
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'placement-grant',
        project_container_id: 'project-c',
        email: OWNER.email,
        role: 'contributor',
        created_by_id: OTHER.id,
        created_at: TS,
        updated_at: TS,
      })
      .execute()
    const allowed = await listMoveDestinations(db, OWNER, 's1')
    if (allowed.kind !== 'ok') throw new Error('expected destinations')
    expect(allowed.projects.map((p) => p.containerId)).toContain('project-c')
    expect(
      (
        await moveShareableContainer(db, OWNER, 's1', {
          type: 'project',
          projectId: 'project-c',
        })
      ).kind,
    ).toBe('ok')
    await db
      .deleteFrom('project_share_defaults')
      .where('id', '=', 'placement-grant')
      .execute()
    expect(
      await moveShareableContainer(db, OWNER, 's1', {
        type: 'project',
        projectId: 'project-c',
      }),
    ).toEqual({ kind: 'invalid-destination' })
  })

  test('owner moves a shareable from inbox into a project', async () => {
    const result = await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'project-a',
    })
    expect(result).toMatchObject({ kind: 'ok', containerId: 'project-a' })
    expect(result).toMatchObject({
      visibility: 'private',
      projectAudienceMayChange: false,
    })
    expect(await containerOf(db, 's1')).toBe('project-a')
  })

  test('keeps pins when the destination project is invalid', async () => {
    await db
      .insertInto('project_pins')
      .values({
        container_id: 'inbox-owner',
        shareable_id: 's1',
        pinned_by_user_id: OWNER.id,
        created_at: TS,
      })
      .execute()
    const result = await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'missing-project',
    })
    expect(result).toEqual({ kind: 'invalid-destination' })
    expect(
      await db
        .selectFrom('project_pins')
        .selectAll()
        .where('shareable_id', '=', 's1')
        .execute(),
    ).toHaveLength(1)
  })

  test('owner moves a shareable back into their own inbox', async () => {
    await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'project-a',
    })
    const result = await moveShareableContainer(db, OWNER, 's1', {
      type: 'inbox',
    })
    expect(result).toMatchObject({ kind: 'ok', containerId: 'inbox-owner' })
    expect(await containerOf(db, 's1')).toBe('inbox-owner')
  })

  test('reports project audience changes for project-visible project moves', async () => {
    await db
      .updateTable('shareables')
      .set({ container_id: 'project-a', visibility: 'project' })
      .where('id', '=', 's1')
      .execute()

    const result = await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'project-c',
    })

    expect(result).toMatchObject({
      kind: 'ok',
      containerId: 'project-c',
      visibility: 'project',
      projectAudienceMayChange: true,
    })
  })

  test('returns project-visible shareables to inbox as private', async () => {
    await db
      .updateTable('shareables')
      .set({ container_id: 'project-a', visibility: 'project' })
      .where('id', '=', 's1')
      .execute()

    const result = await moveShareableContainer(db, OWNER, 's1', {
      type: 'inbox',
    })

    expect(result).toMatchObject({
      kind: 'ok',
      containerId: 'inbox-owner',
      visibility: 'private',
      projectAudienceMayChange: false,
    })
  })

  test('a workspace admin may move another user shareable', async () => {
    const result = await moveShareableContainer(db, ADMIN, 's1', {
      type: 'project',
      projectId: 'project-a',
    })
    expect(result.kind).toBe('ok')
    expect(await containerOf(db, 's1')).toBe('project-a')
  })

  test('a non-owner non-admin cannot move it and existence stays hidden', async () => {
    const result = await moveShareableContainer(db, OTHER, 's1', {
      type: 'project',
      projectId: 'project-a',
    })
    expect(result).toEqual({ kind: 'not-found' })
    expect(await containerOf(db, 's1')).toBe('inbox-owner')
  })

  test('rejects an archived project as destination', async () => {
    const result = await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'project-archived',
    })
    expect(result).toEqual({ kind: 'invalid-destination' })
    expect(await containerOf(db, 's1')).toBe('inbox-owner')
  })

  test('rejects a project in another workspace', async () => {
    const result = await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'project-b',
    })
    expect(result).toEqual({ kind: 'invalid-destination' })
    expect(await containerOf(db, 's1')).toBe('inbox-owner')
  })

  test('does not apply the destination project share defaults', async () => {
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'psd-1',
        project_container_id: 'project-a',
        email: 'reviewer@partner.example',
        role: 'viewer',
        display_name: null,
        created_by_id: OWNER.id,
        created_at: TS,
        updated_at: TS,
      })
      .execute()

    await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'project-a',
    })

    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', 's1')
      .execute()
    expect(grants).toEqual([])
  })

  test('does not add a workspace contributor', async () => {
    await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'project-a',
    })
    const count = await db
      .selectFrom('workspace_members')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where('status', '!=', 'removed')
      .where('first_contributed_at', 'is not', null)
      .executeTakeFirstOrThrow()
    expect(Number(count.total)).toBe(0)
    const reservations = await db
      .selectFrom('contributor_slot_reservations')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .executeTakeFirstOrThrow()
    expect(Number(reservations.total)).toBe(0)
  })

  test('creates the owner inbox when none exists yet', async () => {
    await db
      .updateTable('shareables')
      .set({ container_id: 'project-a' })
      .where('id', '=', 's1')
      .execute()
    await db
      .deleteFrom('artifact_containers')
      .where('id', '=', 'inbox-owner')
      .execute()

    const result = await moveShareableContainer(db, OWNER, 's1', {
      type: 'inbox',
    })
    expect(result.kind).toBe('ok')
    const ownerInbox = await db
      .selectFrom('artifact_containers')
      .select('id')
      .where('workspace_id', '=', 'ws-a')
      .where('kind', '=', 'inbox')
      .where('owner_user_id', '=', OWNER.id)
      .executeTakeFirst()
    expect(ownerInbox).toBeDefined()
    expect(await containerOf(db, 's1')).toBe(ownerInbox?.id)
  })
})

describe('moving a private file into a project', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seed(db)
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'private' })
      .where('id', 'in', ['project-a', 'project-c'])
      .execute()
  })

  afterEach(async () => {
    await db.destroy()
  })

  const intoProjectA = { type: 'project', projectId: 'project-a' } as const

  test('an owner move into a members-only project shares it with the project', async () => {
    const result = await moveShareableContainer(db, OWNER, 's1', intoProjectA)
    expect(result).toMatchObject({
      kind: 'ok',
      visibility: 'project',
      audience: { kind: 'adopted-project', from: 'private' },
    })
    expect(await visibilityOf(db, 's1')).toBe('project')
    expect(await visibilityEvents(db)).toEqual([
      { actor_user_id: OWNER.id, payload: { from: 'private', to: 'project' } },
    ])
  })

  test('a grantee keeps access and a project member gains it', async () => {
    await db
      .insertInto('shareable_grants')
      .values({
        shareable_id: 's1',
        granted_email: OTHER.email,
        granted_at: TS,
        granted_by: OWNER.id,
      })
      .execute()
    await db
      .insertInto('project_share_defaults')
      .values(projectMember('project-a', ADMIN.email))
      .execute()
    expect(await opens(db, OTHER.id)).toBe('open')
    expect(await opens(db, ADMIN.id)).toBe('denied')

    await moveShareableContainer(db, OWNER, 's1', intoProjectA)

    expect(await opens(db, OTHER.id)).toBe('open')
    expect(await opens(db, ADMIN.id)).toBe('open')
  })

  test('a workspace admin moves a private file without showing it to the project', async () => {
    const result = await moveShareableContainer(db, ADMIN, 's1', intoProjectA)
    expect(result).toMatchObject({
      kind: 'ok',
      visibility: 'private',
      audience: { kind: 'unchanged' },
    })
    expect(await containerOf(db, 's1')).toBe('project-a')
    expect(await visibilityEvents(db)).toEqual([])
  })

  test('keep_visibility leaves it private', async () => {
    const result = await moveShareableContainer(
      db,
      OWNER,
      's1',
      intoProjectA,
      null,
      { keepVisibility: true },
    )
    expect(result).toMatchObject({
      kind: 'ok',
      containerId: 'project-a',
      visibility: 'private',
      audience: { kind: 'kept-private', reason: 'requested' },
    })
    expect(await visibilityEvents(db)).toEqual([])
  })

  test('an everyone-in-the-workspace project leaves it private with a reason', async () => {
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'workspace' })
      .where('id', '=', 'project-a')
      .execute()
    const result = await moveShareableContainer(db, OWNER, 's1', intoProjectA)
    expect(result).toMatchObject({
      visibility: 'private',
      audience: { kind: 'kept-private', reason: 'workspace-project' },
    })
    expect(await visibilityEvents(db)).toEqual([])
  })

  test('a project with an outside member leaves it private with a reason', async () => {
    await db
      .insertInto('project_share_defaults')
      .values(projectMember('project-a', 'reviewer@partner.example'))
      .execute()
    const result = await moveShareableContainer(db, OWNER, 's1', intoProjectA)
    expect(result).toMatchObject({
      visibility: 'private',
      audience: { kind: 'kept-private', reason: 'external-members' },
    })
    expect(await opens(db, ADMIN.id)).toBe('denied')
  })

  async function makeOtherAContributor() {
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: OTHER.id,
        role: 'member',
        status: 'active',
        created_at: TS,
        updated_at: TS,
      })
      .execute()
    await db
      .insertInto('project_share_defaults')
      .values(
        ['project-a', 'project-c'].map((projectId) => ({
          ...projectMember(projectId, OTHER.email),
          role: 'contributor' as const,
        })),
      )
      .execute()
  }

  test('a collaborator cannot move a private file, so it never adopts', async () => {
    await makeOtherAContributor()
    await db
      .updateTable('shareables')
      .set({ container_id: 'project-c' })
      .where('id', '=', 's1')
      .execute()
    expect(await moveShareableContainer(db, OTHER, 's1', intoProjectA)).toEqual(
      { kind: 'not-found' },
    )
    expect(await visibilityOf(db, 's1')).toBe('private')
    expect(await containerOf(db, 's1')).toBe('project-c')
  })

  test('a contributor moves a project file only where the same people can view it', async () => {
    await makeOtherAContributor()
    await db
      .updateTable('shareables')
      .set({ container_id: 'project-c', visibility: 'project' })
      .where('id', '=', 's1')
      .execute()
    const extra = projectMember('project-a', 'extra@example.com')
    await db.insertInto('project_share_defaults').values(extra).execute()
    const refused = { kind: 'audience-change-not-allowed' }
    expect(await moveShareableContainer(db, OTHER, 's1', intoProjectA)).toEqual(
      refused,
    )
    expect(
      await moveShareableContainer(db, OTHER, 's1', { type: 'inbox' }),
    ).toEqual(refused)
    expect(await containerOf(db, 's1')).toBe('project-c')
    expect(await visibilityOf(db, 's1')).toBe('project')

    await db
      .deleteFrom('project_share_defaults')
      .where('id', '=', extra.id)
      .execute()
    expect(
      await moveShareableContainer(db, OTHER, 's1', intoProjectA),
    ).toMatchObject({ kind: 'ok', visibility: 'project' })
  })

  test('a manager of the current project moves a project file anywhere they can post', async () => {
    await makeOtherAContributor()
    await db
      .updateTable('project_share_defaults')
      .set({ role: 'manager' })
      .where('project_container_id', '=', 'project-c')
      .where('email', '=', OTHER.email)
      .execute()
    await db
      .insertInto('project_share_defaults')
      .values(projectMember('project-a', 'extra@example.com'))
      .execute()
    await db
      .updateTable('shareables')
      .set({ container_id: 'project-c', visibility: 'project' })
      .where('id', '=', 's1')
      .execute()
    expect(
      await moveShareableContainer(db, OTHER, 's1', intoProjectA),
    ).toMatchObject({ kind: 'ok', visibility: 'project' })
    expect(await containerOf(db, 's1')).toBe('project-a')
  })

  test.each(['workspace', 'link'] as const)(
    'a %s file keeps its visibility',
    async (visibility) => {
      await db
        .updateTable('shareables')
        .set({ visibility })
        .where('id', '=', 's1')
        .execute()
      const result = await moveShareableContainer(db, OWNER, 's1', intoProjectA)
      expect(result).toMatchObject({
        visibility,
        audience: { kind: 'unchanged' },
      })
    },
  )
})

describe('listMoveDestinations', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seed(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('flags the current inbox and excludes archived projects', async () => {
    const result = await listMoveDestinations(db, OWNER, 's1')
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.inbox?.isCurrent).toBe(true)
    const ids = result.projects.map((p) => p.containerId)
    expect(ids).toContain('project-a')
    expect(ids).not.toContain('project-archived')
    expect(ids).not.toContain('project-b')
  })

  test('marks a project the shareable already lives in as current', async () => {
    await moveShareableContainer(db, OWNER, 's1', {
      type: 'project',
      projectId: 'project-a',
    })
    const result = await listMoveDestinations(db, OWNER, 's1')
    if (result.kind !== 'ok') throw new Error('expected ok')
    expect(result.inbox?.isCurrent).toBe(false)
    expect(
      result.projects.find((p) => p.containerId === 'project-a')?.isCurrent,
    ).toBe(true)
  })

  test('hides the shareable from a non-owner non-admin', async () => {
    const result = await listMoveDestinations(db, OTHER, 's1')
    expect(result).toEqual({ kind: 'not-found' })
  })
})

async function visibilityOf(db: Kysely<DB>, shareableId: string) {
  const row = await db
    .selectFrom('shareables')
    .select('visibility')
    .where('id', '=', shareableId)
    .executeTakeFirstOrThrow()
  return row.visibility
}

async function visibilityEvents(db: Kysely<DB>) {
  const rows = await db
    .selectFrom('activities')
    .select(['actor_user_id', 'payload'])
    .where('type', '=', 'visibility_changed')
    .execute()
  return rows.map((row) => ({
    actor_user_id: row.actor_user_id,
    payload: JSON.parse(String(row.payload)),
  }))
}

async function opens(db: Kysely<DB>, viewerUserId: string) {
  return (await openShareable(db, { shareableId: 's1', viewerUserId, now: TS }))
    .kind
}

function projectMember(projectId: string, email: string) {
  return {
    id: `psd-${projectId}-${email}`,
    project_container_id: projectId,
    email,
    role: 'viewer' as const,
    display_name: null,
    created_by_id: 'u-owner',
    created_at: TS,
    updated_at: TS,
  }
}

async function containerOf(db: Kysely<DB>, shareableId: string) {
  const row = await db
    .selectFrom('shareables')
    .select('container_id')
    .where('id', '=', shareableId)
    .executeTakeFirstOrThrow()
  return row.container_id
}

async function seed(db: Kysely<DB>) {
  await db
    .insertInto('workspaces')
    .values([
      workspace('ws-a', 'example.com'),
      workspace('ws-b', 'other.example'),
    ])
    .execute()
  await db
    .insertInto('users')
    .values([
      user('u-owner', 'owner@example.com', 'ws-a'),
      user('u-other', 'other@example.com', 'ws-a'),
      user('u-admin', 'admin@example.com', 'ws-a'),
    ])
    .execute()
  await db
    .insertInto('workspace_members')
    .values({
      workspace_id: 'ws-a',
      user_id: 'u-admin',
      role: 'admin',
      status: 'active',
      created_at: TS,
      updated_at: TS,
    })
    .execute()
  await db
    .insertInto('artifact_containers')
    .values([
      inbox('inbox-owner', 'ws-a', 'u-owner'),
      project('project-a', 'ws-a', null),
      project('project-c', 'ws-a', null),
      project('project-archived', 'ws-a', TS),
      project('project-b', 'ws-b', null),
    ])
    .execute()
  await db
    .insertInto('shareables')
    .values({
      id: 's1',
      workspace_id: 'ws-a',
      owner_user_id: 'u-owner',
      slug: null,
      name: 'Weekly report',
      derived_title: null,
      title_override: null,
      description: null,
      artifact_kind: 'html_page',
      visibility: 'private',
      current_version_id: null,
      container_id: 'inbox-owner',
      created_at: TS,
      updated_at: TS,
      last_accessed_at: null,
    })
    .execute()
}

function workspace(id: string, hd: string) {
  return {
    id,
    hd,
    name: id,
    created_at: TS,
    plan: 'team' as const,
    storage_used_bytes: 0,
    storage_updated_at: TS,
  }
}

function user(id: string, email: string, workspaceId: string) {
  return {
    id,
    email,
    email_verified: 1,
    name: id,
    image: null,
    created_at: TS,
    updated_at: TS,
    workspace_id: workspaceId,
    locale: null,
  }
}

function inbox(id: string, workspaceId: string, ownerUserId: string) {
  return {
    id,
    workspace_id: workspaceId,
    kind: 'inbox' as const,
    owner_user_id: ownerUserId,
    created_by_id: ownerUserId,
    name: '未整理',
    description: null,
    archived_at: null,
    created_at: TS,
    updated_at: TS,
  }
}

function project(id: string, workspaceId: string, archivedAt: string | null) {
  return {
    id,
    workspace_id: workspaceId,
    kind: 'project' as const,
    owner_user_id: null,
    created_by_id: 'u-owner',
    name: id,
    description: null,
    archived_at: archivedAt,
    created_at: TS,
    updated_at: TS,
  }
}
