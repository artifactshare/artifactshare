import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import {
  isTeamWorkspaceAdmin,
  isWorkspaceAdminOnAnyPlan,
} from '~/modules/access'

async function seedWorkspaces(db: Kysely<DB>) {
  await db
    .insertInto('workspaces')
    .values([
      {
        id: 'ws-a',
        hd: 'example.com',
        name: 'Owner workspace',
        created_at: '2026-05-22T00:00:00.000Z',
      },
      {
        id: 'ws-b',
        hd: null,
        name: 'Viewer workspace',
        created_at: '2026-05-22T00:00:00.000Z',
      },
    ])
    .execute()
  await db
    .insertInto('users')
    .values({
      id: 'owner-1',
      email: 'owner@example.com',
      email_verified: 1,
      name: 'Owner',
      image: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      workspace_id: 'ws-a',
      locale: null,
    })
    .execute()
  await db
    .insertInto('artifact_containers')
    .values({
      id: 'owner-inbox',
      workspace_id: 'ws-a',
      kind: 'inbox',
      owner_user_id: 'owner-1',
      created_by_id: 'owner-1',
      name: '未整理',
      description: null,
      archived_at: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
  await db
    .insertInto('shareables')
    .values({
      id: 'share1',
      workspace_id: 'ws-a',
      owner_user_id: 'owner-1',
      slug: null,
      name: 'sample.html',
      derived_title: 'Sample',
      title_override: null,
      description: null,
      artifact_kind: 'html_page',
      visibility: 'private',
      current_version_id: null,
      view_count: 0,
      container_id: 'owner-inbox',
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      last_accessed_at: null,
    })
    .execute()
}

describe('isWorkspaceAdminOnAnyPlan', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    db = createMigratedInMemoryDb().db
    await seedWorkspaces(db)
    await db
      .insertInto('users')
      .values({
        id: 'admin-1',
        email: 'admin@example.com',
        email_verified: 1,
        name: 'Admin',
        image: null,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
        workspace_id: 'ws-a',
        locale: null,
      })
      .execute()
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'admin-1',
        role: 'admin',
        status: 'active',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('grants a recorded admin of the workspace', async () => {
    const result = await isWorkspaceAdminOnAnyPlan(
      db,
      { id: 'admin-1', workspaceId: 'ws-a' },
      'ws-a',
    )
    expect(result).toBe(true)
  })

  test('denies a non-admin member of the workspace', async () => {
    const result = await isWorkspaceAdminOnAnyPlan(
      db,
      { id: 'owner-1', workspaceId: 'ws-a' },
      'ws-a',
    )
    expect(result).toBe(false)
  })

  test('denies when the user belongs to a different workspace than the target', async () => {
    // admin-1 is a recorded admin of ws-a, but the caller's own workspace is
    // ws-b — admin rights never cross workspaces, so the guard denies it.
    const result = await isWorkspaceAdminOnAnyPlan(
      db,
      { id: 'admin-1', workspaceId: 'ws-b' },
      'ws-a',
    )
    expect(result).toBe(false)
  })
})

describe('isTeamWorkspaceAdmin', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    db = createMigratedInMemoryDb().db
    await seedWorkspaces(db)
    await db
      .insertInto('users')
      .values({
        id: 'admin-1',
        email: 'admin@example.com',
        email_verified: 1,
        name: 'Admin',
        image: null,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
        workspace_id: 'ws-a',
        locale: null,
      })
      .execute()
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'admin-1',
        role: 'admin',
        status: 'active',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('grants a team workspace admin', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'team' })
      .where('id', '=', 'ws-a')
      .execute()

    const result = await isTeamWorkspaceAdmin(
      db,
      { id: 'admin-1', workspaceId: 'ws-a' },
      'ws-a',
    )
    expect(result).toBe(true)
  })

  test('denies a free workspace admin', async () => {
    const result = await isTeamWorkspaceAdmin(
      db,
      { id: 'admin-1', workspaceId: 'ws-a' },
      'ws-a',
    )
    expect(result).toBe(false)
  })

  test('isWorkspaceAdminOnAnyPlan stays true for a free workspace admin', async () => {
    const result = await isWorkspaceAdminOnAnyPlan(
      db,
      { id: 'admin-1', workspaceId: 'ws-a' },
      'ws-a',
    )
    expect(result).toBe(true)
  })
})
