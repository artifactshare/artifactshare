import { describe, expect, test, vi } from 'vitest'
import type { Kysely } from 'kysely'
import { sessionUser } from '~/test/auth-fixtures'
import { actionArgs, loaderArgs } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const dbHolder = vi.hoisted(() => ({ db: null as unknown }))

vi.mock('~/services/db.server', () => ({ createDb: () => dbHolder.db }))
vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('~/lib/feature-flags.server', async (importOriginal) =>
  importOriginal(),
)
const uploadAccess = vi.hoisted(() => ({ kind: 'allowed' as string }))
vi.mock('~/services/upload/upload-access.server', () => ({
  checkUploadAccess: async () => ({ kind: uploadAccess.kind }),
}))

import { action, loader } from './projects'

const viewer = sessionUser({
  id: 'u1',
  workspaceId: 'w1',
  email: 'u1@example.com',
  name: 'User One',
  hd: 'example.com',
})

type Db = Kysely<DB>

async function fixture() {
  const f = createMigratedInMemoryDb()
  const db = f.db as Db
  dbHolder.db = db
  await db
    .insertInto('workspaces')
    .values({
      id: 'w1',
      name: 'Workspace',
      hd: 'example.com',
      ms_tenant_id: null,
      email_domain: null,
      created_at: '2026-01-01T00:00:00Z',
    })
    .execute()
  await db
    .insertInto('users')
    .values({
      id: 'u1',
      email: 'u1@example.com',
      name: 'u1',
      email_verified: 1,
      image: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      workspace_id: 'w1',
      locale: null,
    })
    .execute()
  async function project(id: string, visibility: 'workspace' | 'private') {
    await db
      .insertInto('artifact_containers')
      .values({
        id,
        workspace_id: 'w1',
        kind: 'project',
        owner_user_id: null,
        created_by_id: null,
        name: `Project ${id}`,
        base_visibility: visibility,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      })
      .execute()
  }
  return { db, project }
}

function projectsLoaderArgs() {
  return loaderArgs({ user: viewer, url: 'https://example.com/projects' })
}

function joinArgs(intent: string, projectId: string) {
  return actionArgs({
    user: viewer,
    request: new Request('https://example.com/projects', {
      method: 'POST',
      body: new URLSearchParams({ intent, projectId }),
    }),
  })
}

describe('projects index loader', () => {
  test('returns workspace projects and membership rows', async () => {
    const { project } = await fixture()
    await project('p1', 'workspace')
    const data = await loader(projectsLoaderArgs())
    expect(data.rows.map((r) => r.id)).toEqual(['p1'])
  })

  test('hides private projects from membership rows', async () => {
    const { project } = await fixture()
    await project('p-open', 'workspace')
    await project('p-priv', 'private')
    const data = await loader(projectsLoaderArgs())
    expect(data.rows.map((r) => r.id)).toEqual(['p-open'])
  })
})

describe('projects index join action', () => {
  test('member joins an open project', async () => {
    const { db, project } = await fixture()
    await project('p1', 'workspace')
    const result = await action(joinArgs('join-project', 'p1'))
    expect(result).toEqual({ intent: 'join-project', result: 'joined' })
    expect(
      await db.selectFrom('project_members').selectAll().execute(),
    ).toHaveLength(1)
  })

  test('read-only user without upload access can still join', async () => {
    uploadAccess.kind = 'denied'
    const { db, project } = await fixture()
    await project('p1', 'workspace')
    const result = await action(joinArgs('join-project', 'p1'))
    uploadAccess.kind = 'allowed'
    expect(result).toEqual({ intent: 'join-project', result: 'joined' })
    expect(
      await db.selectFrom('project_members').selectAll().execute(),
    ).toHaveLength(1)
  })

  test('non-stakeholder join of a private project is 404', async () => {
    const { project } = await fixture()
    await project('p-priv', 'private')
    await expect(
      action(joinArgs('join-project', 'p-priv')),
    ).rejects.toMatchObject({ status: 404 })
  })
})

describe('projects index create action', () => {
  function create(fields: Record<string, string>) {
    return action(
      actionArgs({
        user: viewer,
        request: new Request('https://example.com/projects', {
          method: 'POST',
          body: new URLSearchParams({ intent: 'create-project', ...fields }),
        }),
      }),
    )
  }

  function rejected(response: unknown) {
    const { data, init } = response as {
      data: { intent: string; result: { error: { fieldErrors: unknown } } }
      init: { status: number }
    }
    return {
      intent: data.intent,
      status: init.status,
      fieldErrors: data.result.error.fieldErrors,
    }
  }

  test('creates the project with the trimmed name and description and opens it', async () => {
    const { db } = await fixture()
    const response = await create({
      name: '  Launch  ',
      description: '  Plans  ',
      base_visibility: 'private',
    })
    const row = await db
      .selectFrom('artifact_containers')
      .select(['id', 'name', 'description', 'base_visibility'])
      .where('kind', '=', 'project')
      .executeTakeFirstOrThrow()
    expect(row).toMatchObject({
      name: 'Launch',
      description: 'Plans',
      base_visibility: 'private',
    })
    expect(response).toBeInstanceOf(Response)
    expect((response as Response).headers.get('Location')).toBe(
      `/projects/${row.id}`,
    )
  })

  test('a retry with the same form key opens the first project and leaves a one-time notice for it', async () => {
    const { db } = await fixture()
    const key = '4f9a7c2e-1b3d-4e5f-8a6b-7c8d9e0f1a2b'
    const first = (await create({
      name: 'Launch',
      idempotencyKey: key,
    })) as Response
    const retry = (await create({
      name: 'Launch plans',
      idempotencyKey: key,
    })) as Response
    const rows = await db
      .selectFrom('artifact_containers')
      .select(['id', 'name'])
      .where('kind', '=', 'project')
      .execute()

    expect(rows).toEqual([{ id: expect.any(String), name: 'Launch' }])
    expect(first.headers.get('Location')).toBe(`/projects/${rows[0]?.id}`)
    expect(first.headers.get('Set-Cookie')).toBeNull()
    expect(retry.headers.get('Location')).toBe(`/projects/${rows[0]?.id}`)
    expect(retry.headers.get('Set-Cookie')).toMatch(
      /^project-replayed=.*Path=\/projects/u,
    )
  })

  test('a name of spaces only comes back on the name field and creates nothing', async () => {
    const { db } = await fixture()
    expect(rejected(await create({ name: '   ' }))).toEqual({
      intent: 'create-project',
      status: 400,
      fieldErrors: { name: ['project.errorNameRequired'] },
    })
    expect(
      await db.selectFrom('artifact_containers').selectAll().execute(),
    ).toHaveLength(0)
  })

  test('a name another active project uses comes back on the name field', async () => {
    const { db, project } = await fixture()
    await project('p1', 'workspace')
    expect(rejected(await create({ name: 'Project p1' }))).toEqual({
      intent: 'create-project',
      status: 409,
      fieldErrors: { name: ['project.errorNameConflict'] },
    })
    expect(
      await db.selectFrom('artifact_containers').selectAll().execute(),
    ).toHaveLength(1)
  })

  test('a person who cannot upload is told so without a field error', async () => {
    uploadAccess.kind = 'denied'
    await fixture()
    const result = await create({ name: 'Launch' })
    uploadAccess.kind = 'allowed'
    expect(result).toEqual({
      intent: 'create-project',
      errorKey: 'project.errorCreateNotAllowed',
    })
  })
})
