import { resolveArtifactKey } from '~/services/artifact/artifact-keys.server'
import type { DatabaseSync } from 'node:sqlite'
import { sql, type Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MAX_GRANT_EMAILS } from '~/lib/grant-emails'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { createD1BatchFixture } from '~/test/d1-batch-mock'
import type { DB } from '~/types/db'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import {
  canEditProjectContainer,
  findWorkspaceProject,
  findWorkspaceProjectAnyState,
  getProjectContainerWorkspaceId,
  listArchivedWorkspaceProjects,
  listWorkspaceProjects,
  normalizeProjectDescription,
  normalizeProjectName,
  parseProjectBaseVisibility,
} from './projects.server'
import {
  archiveProjectContainer,
  createProjectContainer,
  editProjectContainerSettings,
  unarchiveProjectContainer,
  updateProjectContainer,
} from './project-lifecycle.server'
import {
  listProjectShareDefaults,
  lookupProjectShareDefaultUsers,
  saveProjectShareDefaults as saveProjectShareDefaultsService,
} from './project-share-defaults.server'
import {
  canPlaceIntoProject,
  resolveUploadContainer,
  listPlacementProjects,
} from './project-placement.server'
import { findWritableShareable, projectPlacementSql } from '~/modules/access'

const OWNER = { id: 'u1', email: 'owner@example.com', emailVerified: true }

// Existing normalization tests predate the actor-shaped service boundary and
// all seed the same creator. Keep their fixtures compact while routing every
// call through the production actor API.
function saveProjectShareDefaults(
  db: Parameters<typeof saveProjectShareDefaultsService>[0],
  workspaceId: string,
  projectId: string,
  _createdById: string,
  payload: Parameters<typeof saveProjectShareDefaultsService>[4],
  ownerEmail?: string | null,
) {
  return saveProjectShareDefaultsService(
    db,
    workspaceId,
    projectId,
    { id: 'u1', email: 'owner@example.com', emailVerified: true },
    payload,
    ownerEmail,
  )
}

describe('project input normalization', () => {
  test.each([
    ['trims names', '  Launch  ', 'Launch'],
    ['rejects non-string names', 42, null],
    ['rejects empty names', '', null],
    ['rejects whitespace-only names', '  \t', null],
    ['truncates names at 120 characters', 'x'.repeat(121), 'x'.repeat(120)],
    ['keeps names within the limit', 'Launch', 'Launch'],
  ])('%s', (_, input, expected) =>
    expect(normalizeProjectName(input)).toBe(expected),
  )

  test.each([
    ['trims descriptions', '  Details  ', 'Details'],
    ['rejects non-string descriptions', {}, null],
    ['rejects empty descriptions', '', null],
    ['rejects whitespace-only descriptions', '  \n', null],
    [
      'truncates descriptions at 500 characters',
      'x'.repeat(501),
      'x'.repeat(500),
    ],
    ['keeps descriptions within the limit', 'Details', 'Details'],
  ])('%s', (_, input, expected) =>
    expect(normalizeProjectDescription(input)).toBe(expected),
  )

  test.each([
    ['accepts private', 'private', 'private'],
    ['defaults unknown values to workspace', 'public', 'workspace'],
    ['defaults non-string values to workspace', null, 'workspace'],
  ])('%s', (_, input, expected) =>
    expect(parseProjectBaseVisibility(input)).toBe(expected),
  )
})

describe('project share defaults', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus' })
      .where('id', '=', 'ws-a')
      .execute()
    await seedProject(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  async function listEmails(): Promise<string[]> {
    const rows = await db
      .selectFrom('project_share_defaults')
      .select('email')
      .where('project_container_id', '=', 'project-a')
      .orderBy('email', 'asc')
      .execute()
    return rows.map((row) => row.email)
  }

  async function getDefaultRow(email: string) {
    return db
      .selectFrom('project_share_defaults')
      .select(['email', 'role', 'created_at', 'updated_at'])
      .where('project_container_id', '=', 'project-a')
      .where('email', '=', email)
      .executeTakeFirst()
  }

  test('adds one intended grant with the specified role when unrelated containers exist', async () => {
    await seedWorkspaceB(db)
    await seedProjectB(db)
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [{ email: 'c@example.com', role: 'contributor' }],
      }),
    ).resolves.toBe('ok')

    const row = await getDefaultRow('c@example.com')
    expect(row?.role).toBe('contributor')
    expect(
      await db
        .selectFrom('project_share_defaults')
        .select(['project_container_id', 'email', 'role'])
        .execute(),
    ).toEqual([
      {
        project_container_id: 'project-a',
        email: 'c@example.com',
        role: 'contributor',
      },
    ])
  })

  test('drops malformed emails from addEntries (matches addEmails validation)', async () => {
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [
          { email: 'not an email', role: 'viewer' },
          { email: 'ok@example.com', role: 'contributor' },
        ],
      }),
    ).resolves.toBe('ok')

    expect(await listEmails()).toEqual(['ok@example.com'])
  })

  test('addEmails adds workspace people as contributors and outside people as viewers, like the members dialog', async () => {
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: ['teammate@example.com', 'guest@outside.test'],
      }),
    ).resolves.toBe('ok')

    expect((await getDefaultRow('teammate@example.com'))?.role).toBe(
      'contributor',
    )
    expect((await getDefaultRow('guest@outside.test'))?.role).toBe('viewer')
  })

  test('roleChanges update the role without resetting created_at', async () => {
    await saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
      addEmails: ['role@example.com'],
    })
    const before = await getDefaultRow('role@example.com')
    expect(before?.role).toBe('contributor')

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        roleChanges: [{ email: 'role@example.com', role: 'manager' }],
      }),
    ).resolves.toBe('ok')

    const after = await getDefaultRow('role@example.com')
    expect(after?.role).toBe('manager')
    expect(after?.created_at).toBe(before?.created_at)
  })

  test('rejects addEntries beyond the individual share limit', async () => {
    await seedMaxShareDefaults(db)

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [{ email: 'next@example.com', role: 'contributor' }],
      }),
    ).resolves.toBe('too-many')

    const count = await db
      .selectFrom('project_share_defaults')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where('project_container_id', '=', 'project-a')
      .executeTakeFirstOrThrow()
    expect(Number(count.total)).toBe(MAX_GRANT_EMAILS)
  })

  test('does not change role when re-adding an existing email via addEntries', async () => {
    await saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
      addEmails: ['existing@example.com'],
    })
    expect((await getDefaultRow('existing@example.com'))?.role).toBe(
      'contributor',
    )

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [{ email: 'existing@example.com', role: 'manager' }],
      }),
    ).resolves.toBe('ok')

    expect((await getDefaultRow('existing@example.com'))?.role).toBe(
      'contributor',
    )
  })

  test('stores added emails lowercased and ignores re-adds', async () => {
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: [' Team@Example.com '],
      }),
    ).resolves.toBe('ok')
    expect(await listEmails()).toEqual(['team@example.com'])

    // 大文字で再追加しても、小文字化により既存とみなして増えない。
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: ['TEAM@example.com'],
      }),
    ).resolves.toBe('ok')
    expect(await listEmails()).toEqual(['team@example.com'])
  })

  test('treats a mixed-case stored email as existing on re-add (no duplicate row)', async () => {
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'psd-mixed',
        project_container_id: 'project-a',
        email: 'Viewer@Example.com',
        role: 'viewer',
        display_name: null,
        created_by_id: 'u1',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: ['viewer@example.com'],
      }),
    ).resolves.toBe('ok')

    // 既存行を素の row.email でなく lower で照合するので、重複行は増えない。
    expect(await listEmails()).toEqual(['Viewer@Example.com'])
  })

  test('applies removes and adds in a single save', async () => {
    await saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
      addEmails: ['a@example.com', 'b@example.com'],
    })
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: ['c@example.com'],
        removeEmails: ['a@example.com'],
      }),
    ).resolves.toBe('ok')
    expect(await listEmails()).toEqual(['b@example.com', 'c@example.com'])
  })

  test('rejects additions beyond the individual share limit', async () => {
    await seedMaxShareDefaults(db)

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: ['next@example.com'],
      }),
    ).resolves.toBe('too-many')

    const count = await db
      .selectFrom('project_share_defaults')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where('project_container_id', '=', 'project-a')
      .executeTakeFirstOrThrow()
    expect(Number(count.total)).toBe(MAX_GRANT_EMAILS)
  })

  test('keeps removals intact when the save exceeds the limit', async () => {
    await seedMaxShareDefaults(db)

    // 1 件外して 2 件足すと上限を 1 超えるので too-many。削除は適用しない。
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        removeEmails: ['person-0@example.com'],
        addEmails: ['x@example.com', 'y@example.com'],
      }),
    ).resolves.toBe('too-many')

    expect(await listEmails()).toContain('person-0@example.com')
    const count = await db
      .selectFrom('project_share_defaults')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .where('project_container_id', '=', 'project-a')
      .executeTakeFirstOrThrow()
    expect(Number(count.total)).toBe(MAX_GRANT_EMAILS)
  })

  test('excludes the owner email from additions', async () => {
    await expect(
      saveProjectShareDefaults(
        db,
        'ws-a',
        'project-a',
        'u1',
        { addEmails: ['Owner@example.com', 'teammate@example.com'] },
        'owner@example.com',
      ),
    ).resolves.toBe('ok')
    expect(await listEmails()).toEqual(['teammate@example.com'])
  })

  test('returns not-found for a project outside the workspace', async () => {
    await expect(
      saveProjectShareDefaults(db, 'ws-other', 'project-a', 'u1', {
        addEmails: ['x@example.com'],
      }),
    ).resolves.toBe('not-found')
  })

  test('lookupProjectShareDefaultUsers resolves known users for editors', async () => {
    const result = await lookupProjectShareDefaultUsers(
      db,
      'ws-a',
      'project-a',
      { id: 'u1', email: 'owner@example.com', emailVerified: true },
      ['owner@example.com', 'stranger@example.com'],
    )
    expect(result).toEqual({
      kind: 'ok',
      entries: [
        {
          email: 'owner@example.com',
          user: { id: 'u1', name: 'Owner', image: null, kind: 'human' },
          outside: false,
        },
        { email: 'stranger@example.com', user: null, outside: false },
      ],
    })
  })

  test('lookupProjectShareDefaultUsers marks people outside the workspace', async () => {
    await seedWorkspaceB(db)
    await seedUser(db, {
      id: 'client',
      email: 'client@other.example',
      workspaceId: 'ws-b',
    })

    const result = await lookupProjectShareDefaultUsers(
      db,
      'ws-a',
      'project-a',
      { id: 'u1', email: 'owner@example.com', emailVerified: true },
      ['client@other.example', 'guest@client.example', 'new@example.com'],
    )

    expect(result).toEqual({
      kind: 'ok',
      entries: [
        {
          email: 'client@other.example',
          user: { id: 'client', name: 'client', image: null, kind: 'human' },
          outside: true,
        },
        { email: 'guest@client.example', user: null, outside: true },
        { email: 'new@example.com', user: null, outside: false },
      ],
    })
  })

  async function storedRoles() {
    const rows = await db
      .selectFrom('project_share_defaults')
      .select(['email', 'role'])
      .where('project_container_id', '=', 'project-a')
      .orderBy('email', 'asc')
      .execute()
    return Object.fromEntries(rows.map((row) => [row.email, row.role]))
  }

  test('stores a person from another workspace as a viewer, whatever role the save asks for', async () => {
    await seedWorkspaceB(db)
    await seedUser(db, {
      id: 'client',
      email: 'client@other.example',
      workspaceId: 'ws-b',
    })
    await seedUser(db, {
      id: 'lead',
      email: 'lead@other.example',
      workspaceId: 'ws-b',
    })
    await seedUser(db, {
      id: 'former',
      email: 'former@example.com',
      workspaceId: 'ws-b',
    })
    await seedUser(db, { id: 'teammate', email: 'teammate@example.com' })
    await seedShareDefault(db, {
      email: 'lead@other.example',
      role: 'viewer',
    })

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [
          { email: 'client@other.example', role: 'contributor' },
          { email: 'former@example.com', role: 'manager' },
          { email: 'teammate@example.com', role: 'manager' },
        ],
        roleChanges: [{ email: 'lead@other.example', role: 'manager' }],
      }),
    ).resolves.toBe('ok')

    expect(await storedRoles()).toEqual({
      'client@other.example': 'viewer',
      'former@example.com': 'viewer',
      'lead@other.example': 'viewer',
      'teammate@example.com': 'manager',
    })
  })

  test('stores an address no one has signed in with by whether it is on a workspace domain', async () => {
    await db
      .insertInto('workspace_domain_claims')
      .values({
        domain: 'example.org',
        workspace_id: 'ws-a',
        source: 'microsoft_verified_domain',
        provider_tenant_id: 'tenant-a',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [
          { email: 'guest@client.example', role: 'contributor' },
          { email: 'new@example.com', role: 'contributor' },
          { email: 'new@example.org', role: 'manager' },
        ],
      }),
    ).resolves.toBe('ok')

    expect(await storedRoles()).toEqual({
      'guest@client.example': 'viewer',
      'new@example.com': 'contributor',
      'new@example.org': 'manager',
    })
  })

  test('stores an address no one has signed in with by the domains of a Microsoft workspace', async () => {
    await db
      .updateTable('workspaces')
      .set({ hd: null, ms_tenant_id: 'tenant-a', email_domain: 'example.com' })
      .where('id', '=', 'ws-a')
      .execute()
    await db
      .insertInto('workspace_domain_claims')
      .values({
        domain: 'example.org',
        workspace_id: 'ws-a',
        source: 'microsoft_verified_domain',
        provider_tenant_id: 'tenant-a',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [
          { email: 'guest@client.example', role: 'contributor' },
          { email: 'new@example.com', role: 'manager' },
          { email: 'new@example.org', role: 'manager' },
        ],
      }),
    ).resolves.toBe('ok')

    expect(await storedRoles()).toEqual({
      'guest@client.example': 'viewer',
      'new@example.com': 'manager',
      'new@example.org': 'manager',
    })
    const entries = await listProjectShareDefaults(db, 'ws-a', 'project-a')
    expect(
      Object.fromEntries(entries.map(({ email, outside }) => [email, outside])),
    ).toEqual({
      'guest@client.example': true,
      'new@example.com': false,
      'new@example.org': false,
    })
  })

  test('keeps the role of a workspace member whose address is on another domain', async () => {
    await seedUser(db, { id: 'alias', email: 'alias@secondary.example' })

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [{ email: 'alias@secondary.example', role: 'manager' }],
      }),
    ).resolves.toBe('ok')

    expect(await storedRoles()).toEqual({
      'alias@secondary.example': 'manager',
    })
    const [entry] = await listProjectShareDefaults(
      db,
      'ws-a',
      'project-a',
      'example.com',
    )
    expect(entry).toMatchObject({
      email: 'alias@secondary.example',
      role: 'manager',
      isExternal: true,
      outside: false,
    })
  })

  test('lists one row for an address two accounts share in different letter case, showing the workspace account', async () => {
    await seedWorkspaceB(db)
    await seedUser(db, {
      id: 'a-guest-account',
      email: 'Dual@partner.example',
      workspaceId: 'ws-b',
    })
    await seedUser(db, { id: 'b-teammate', email: 'dual@partner.example' })
    await seedShareDefault(db, {
      email: 'dual@partner.example',
      role: 'contributor',
    })

    const entries = await listProjectShareDefaults(
      db,
      'ws-a',
      'project-a',
      'example.com',
    )

    expect(
      entries.map(({ email, role, outside, user }) => ({
        email,
        role,
        outside,
        userId: user?.id,
      })),
    ).toEqual([
      {
        email: 'dual@partner.example',
        role: 'contributor',
        outside: false,
        userId: 'b-teammate',
      },
    ])
  })

  test('lists a person from another workspace as view only, whatever role is stored', async () => {
    await seedWorkspaceB(db)
    await seedUser(db, {
      id: 'client',
      email: 'client@other.example',
      workspaceId: 'ws-b',
    })
    await seedShareDefault(db, {
      email: 'client@other.example',
      role: 'contributor',
    })
    await seedShareDefault(db, {
      email: 'teammate@example.com',
      role: 'contributor',
    })

    const entries = await listProjectShareDefaults(
      db,
      'ws-a',
      'project-a',
      'example.com',
    )

    expect(
      entries.map(({ email, role, isExternal, outside }) => ({
        email,
        role,
        isExternal,
        outside,
      })),
    ).toEqual([
      {
        email: 'client@other.example',
        role: 'viewer',
        isExternal: true,
        outside: true,
      },
      {
        email: 'teammate@example.com',
        role: 'contributor',
        isExternal: false,
        outside: false,
      },
    ])
  })

  test('lookupProjectShareDefaultUsers denies non-editors', async () => {
    await expect(
      lookupProjectShareDefaultUsers(
        db,
        'ws-a',
        'project-a',
        { id: 'u2', email: 'stranger@example.com', emailVerified: true },
        ['owner@example.com'],
      ),
    ).resolves.toEqual({ kind: 'not-found' })
  })

  test('lookupProjectShareDefaultUsers allows managers', async () => {
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })
    await seedUser(db, {
      id: 'u-manager',
      email: 'manager@example.com',
    })

    const result = await lookupProjectShareDefaultUsers(
      db,
      'ws-a',
      'project-a',
      { id: 'u-manager', email: 'manager@example.com', emailVerified: true },
      ['owner@example.com'],
    )
    expect(result.kind).toBe('ok')
  })

  test('createProjectContainer stores the chosen base visibility', async () => {
    const result = await createProjectContainer(db, 'ws-a', 'u1', {
      name: 'Client',
      description: null,
      baseVisibility: 'private',
    })
    expect(result).toEqual({ kind: 'ok', id: expect.any(String) })
    if (result.kind !== 'ok') return

    const project = await findWorkspaceProject(db, 'ws-a', result.id, {
      id: 'u1',
      email: 'owner@example.com',
      emailVerified: true,
    })
    expect(project?.baseVisibility).toBe('private')
  })

  test('createProjectContainer auto-joins the creator', async () => {
    const result = await createProjectContainer(db, 'ws-a', 'u1', {
      name: 'Auto join',
      description: null,
      baseVisibility: 'workspace',
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    const rows = await db
      .selectFrom('project_members')
      .selectAll()
      .where('container_id', '=', result.id)
      .execute()
    expect(rows.map((r) => r.user_id)).toEqual(['u1'])
  })

  test('createProjectContainer rejects an active name case-insensitively', async () => {
    await expect(
      createProjectContainer(db, 'ws-a', 'u1', {
        name: 'project a',
        description: null,
        baseVisibility: 'workspace',
      }),
    ).resolves.toEqual({ kind: 'project-name-conflict' })
  })

  test('updateProjectContainer changes the base visibility while queuing policy work', async () => {
    await db.deleteFrom('search_index_policy_changes').execute()
    await db.deleteFrom('search_index_ready').execute()
    const updated = await updateProjectContainer(db, 'ws-a', 'project-a', {
      name: 'Project A',
      description: null,
      baseVisibility: 'private',
    })
    expect(updated.kind).toBe('ok')
    expect(updated.kind === 'ok' ? updated.project.baseVisibility : null).toBe(
      'private',
    )
    expect(
      await db
        .selectFrom('search_index_policy_changes')
        .select(['workspace_id', 'kind', 'policy_key'])
        .execute(),
    ).toEqual([
      { workspace_id: 'ws-a', kind: 'container', policy_key: 'project-a' },
    ])
    expect(
      await db
        .selectFrom('search_index_ready')
        .select('workspace_id')
        .execute(),
    ).toEqual([{ workspace_id: 'ws-a' }])
  })

  test('updateProjectContainer rejects another active project name', async () => {
    const created = await createProjectContainer(db, 'ws-a', 'u1', {
      name: 'Second project',
      description: null,
      baseVisibility: 'workspace',
    })
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') return

    await expect(
      updateProjectContainer(db, 'ws-a', created.id, {
        name: 'PROJECT A',
        description: null,
        baseVisibility: 'workspace',
      }),
    ).resolves.toEqual({ kind: 'project-name-conflict' })
  })

  test('editProjectContainerSettings returns the edited project and audience', async () => {
    await saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
      addEmails: ['old@example.com'],
    })

    const result = await editProjectContainerSettings(
      db,
      'ws-a',
      'project-a',
      { id: 'u1', email: 'owner@example.com', emailVerified: true },
      {
        name: ' Renamed project ',
        description: '',
        baseVisibility: 'private',
        addEmails: ['new@example.com'],
        removeEmails: ['old@example.com'],
        archived: true,
      },
    )

    expect(result).toMatchObject({
      kind: 'ok',
      project: {
        id: 'project-a',
        name: 'Renamed project',
        description: null,
        baseVisibility: 'private',
      },
      audience: ['new@example.com'],
    })
    expect(
      result.kind === 'ok' ? result.project.archivedAt : null,
    ).not.toBeNull()
  })

  test('editProjectContainerSettings lets a project manager edit, archive and restore', async () => {
    await seedUser(db, { id: 'u-manager', email: 'manager@example.com' })
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })
    const manager = {
      id: 'u-manager',
      email: 'manager@example.com',
      emailVerified: true,
    }

    await expect(
      editProjectContainerSettings(db, 'ws-a', 'project-a', manager, {
        name: 'Renamed by manager',
        description: 'Managed',
        baseVisibility: 'private',
        addEmails: ['new@example.com'],
      }),
    ).resolves.toMatchObject({
      kind: 'ok',
      project: {
        name: 'Renamed by manager',
        description: 'Managed',
        baseVisibility: 'private',
      },
      audience: ['manager@example.com', 'new@example.com'],
    })

    const archived = await editProjectContainerSettings(
      db,
      'ws-a',
      'project-a',
      manager,
      { archived: true },
    )
    expect(archived.kind).toBe('ok')
    expect(
      archived.kind === 'ok' ? archived.project.archivedAt : null,
    ).not.toBeNull()

    await expect(
      editProjectContainerSettings(db, 'ws-a', 'project-a', manager, {
        archived: false,
        name: 'Restored by manager',
      }),
    ).resolves.toMatchObject({
      kind: 'ok',
      project: { name: 'Restored by manager', archivedAt: null },
    })
  })

  test.each(['contributor', 'viewer'] as const)(
    'editProjectContainerSettings refuses a %s',
    async (role) => {
      await seedUser(db, { id: 'u-member', email: 'member@example.com' })
      await seedShareDefault(db, { email: 'member@example.com', role })
      const member = {
        id: 'u-member',
        email: 'member@example.com',
        emailVerified: true,
      }

      await expect(
        editProjectContainerSettings(db, 'ws-a', 'project-a', member, {
          name: 'Renamed by member',
        }),
      ).resolves.toEqual({ kind: 'forbidden' })
      await expect(
        editProjectContainerSettings(db, 'ws-a', 'project-a', member, {
          archived: true,
        }),
      ).resolves.toEqual({ kind: 'forbidden' })
      await expect(listEmails()).resolves.toEqual(['member@example.com'])
      await expect(
        findWorkspaceProjectAnyState(db, 'ws-a', 'project-a', OWNER),
      ).resolves.toMatchObject({ name: 'Project A', archivedAt: null })
    },
  )

  test('editProjectContainerSettings refuses metadata edits on archived projects', async () => {
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: '2026-06-01T00:00:00.000Z' })
      .where('id', '=', 'project-a')
      .execute()

    await expect(
      editProjectContainerSettings(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        { name: 'Nope' },
      ),
    ).resolves.toEqual({ kind: 'project-archived' })
  })
})

describe('a workspace project whose members only view', () => {
  let db: Kysely<DB>
  const MEMBER = {
    id: 'u-member',
    email: 'member@example.com',
    emailVerified: true,
  }
  const POSTER = {
    id: 'u-poster',
    email: 'poster@example.com',
    emailVerified: true,
  }

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await seedProject(db)
    for (const person of [MEMBER, POSTER])
      await seedUser(db, { id: person.id, email: person.email })
    await db
      .insertInto('workspace_members')
      .values(
        ['u1', MEMBER.id, POSTER.id].map((userId) => ({
          workspace_id: 'ws-a',
          user_id: userId,
          role: userId === 'u1' ? ('owner' as const) : ('member' as const),
          status: 'active' as const,
          created_at: '2026-05-22T00:00:00.000Z',
          updated_at: '2026-05-22T00:00:00.000Z',
        })),
      )
      .execute()
    await seedShareDefault(db, { email: POSTER.email, role: 'contributor' })
    await db
      .insertInto('shareables')
      .values({
        id: 'owner-file',
        workspace_id: 'ws-a',
        owner_user_id: 'u1',
        slug: null,
        name: 'owner-file',
        derived_title: null,
        title_override: null,
        description: null,
        artifact_kind: 'html_page',
        visibility: 'project',
        current_version_id: null,
        container_id: 'project-a',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
        last_accessed_at: null,
      })
      .execute()
  })

  afterEach(async () => {
    await db.destroy()
  })

  async function canPostAndWrite(person: typeof MEMBER) {
    const user = { ...person, workspaceId: 'ws-a' }
    return {
      post: await canPlaceIntoProject(db, user, 'project-a'),
      write: Boolean(await findWritableShareable(db, user, 'owner-file', null)),
    }
  }

  test('a new workspace project lets every member post and write, as before', async () => {
    const created = await createProjectContainer(db, 'ws-a', 'u1', {
      name: 'Fresh',
      description: null,
      baseVisibility: 'workspace',
    })
    expect(created.kind).toBe('ok')
    const id = created.kind === 'ok' ? created.id : ''
    await expect(
      findWorkspaceProject(db, 'ws-a', id, OWNER),
    ).resolves.toMatchObject({ workspaceDefaultRole: 'contributor' })
    await expect(
      canPlaceIntoProject(db, { ...MEMBER, workspaceId: 'ws-a' }, id),
    ).resolves.toBe(true)
    await expect(canPostAndWrite(MEMBER)).resolves.toEqual({
      post: true,
      write: true,
    })
  })

  test("a member without a Can post row can only view, while a Can post member still posts and writes another poster's file and the creator still posts", async () => {
    const result = await editProjectContainerSettings(
      db,
      'ws-a',
      'project-a',
      OWNER,
      { workspaceDefaultRole: 'viewer' },
    )
    expect(result).toMatchObject({
      kind: 'ok',
      project: { baseVisibility: 'workspace', workspaceDefaultRole: 'viewer' },
    })

    await expect(canPostAndWrite(MEMBER)).resolves.toEqual({
      post: false,
      write: false,
    })
    await expect(
      findWorkspaceProject(db, 'ws-a', 'project-a', MEMBER),
    ).resolves.toMatchObject({ id: 'project-a' })
    await expect(canPostAndWrite(POSTER)).resolves.toEqual({
      post: true,
      write: true,
    })
    await expect(
      canPlaceIntoProject(db, { ...OWNER, workspaceId: 'ws-a' }, 'project-a'),
    ).resolves.toBe(true)

    await editProjectContainerSettings(db, 'ws-a', 'project-a', OWNER, {
      workspaceDefaultRole: 'contributor',
    })
    await expect(canPostAndWrite(MEMBER)).resolves.toEqual({
      post: true,
      write: true,
    })
  })

  test('only someone who manages the project changes who can post', async () => {
    await expect(
      editProjectContainerSettings(db, 'ws-a', 'project-a', POSTER, {
        workspaceDefaultRole: 'viewer',
      }),
    ).resolves.toEqual({ kind: 'forbidden' })
    await expect(
      findWorkspaceProject(db, 'ws-a', 'project-a', OWNER),
    ).resolves.toMatchObject({ workspaceDefaultRole: 'contributor' })
  })
})

describe('concurrent project restore', () => {
  let sqlite: DatabaseSync
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createMigratedInMemoryDb()
    sqlite = fixture.sqlite
    db = fixture.db
    await seedWorkspace(db)
    await seedProject(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'team' })
      .where('id', '=', 'ws-a')
      .execute()
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: '2026-06-01T00:00:00.000Z' })
      .where('id', '=', 'project-a')
      .execute()
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('preserves requested metadata when another request restores first', async () => {
    let restoredByConcurrentRequest = false
    let selectQueries = 0
    const racingDb = db.withPlugin({
      transformQuery({ node }) {
        if (node.kind === 'SelectQueryNode') selectQueries += 1
        if (!restoredByConcurrentRequest && selectQueries === 2) {
          sqlite
            .prepare(
              `UPDATE artifact_containers
                  SET archived_at = NULL
                WHERE id = 'project-a'`,
            )
            .run()
          restoredByConcurrentRequest = true
        }
        return node
      },
      async transformResult({ result }) {
        return result
      },
    })

    const result = await editProjectContainerSettings(
      racingDb,
      'ws-a',
      'project-a',
      { id: 'u1', email: 'owner@example.com', emailVerified: true },
      {
        archived: false,
        name: 'Restored name',
        description: 'Restored description',
        baseVisibility: 'private',
      },
    )

    expect(restoredByConcurrentRequest).toBe(true)
    expect(result).toMatchObject({
      kind: 'ok',
      project: {
        name: 'Restored name',
        description: 'Restored description',
        baseVisibility: 'private',
        archivedAt: null,
      },
    })
  })

  test.each([
    { plan: 'team', updateNodeKind: 'UpdateQueryNode' },
    { plan: 'free', updateNodeKind: 'RawNode' },
  ] as const)(
    'plain restore preserves metadata from a concurrent restore on the $plan plan',
    async ({ plan, updateNodeKind }) => {
      await db
        .updateTable('workspaces')
        .set({ plan })
        .where('id', '=', 'ws-a')
        .execute()

      let restoredByConcurrentRequest = false
      const racingDb = db.withPlugin({
        transformQuery({ node }) {
          if (!restoredByConcurrentRequest && node.kind === updateNodeKind) {
            sqlite
              .prepare(
                `UPDATE artifact_containers
                  SET name = 'Concurrent name',
                      description = 'Concurrent description',
                      base_visibility = 'private',
                      archived_at = NULL
                WHERE id = 'project-a'`,
              )
              .run()
            restoredByConcurrentRequest = true
          }
          return node
        },
        async transformResult({ result }) {
          return result
        },
      })

      await expect(
        unarchiveProjectContainer(racingDb, 'ws-a', 'project-a', OWNER),
      ).resolves.toBe('ok')

      expect(restoredByConcurrentRequest).toBe(true)
      await expect(
        db
          .selectFrom('artifact_containers')
          .select(['name', 'description', 'base_visibility', 'archived_at'])
          .where('id', '=', 'project-a')
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({
        name: 'Concurrent name',
        description: 'Concurrent description',
        base_visibility: 'private',
        archived_at: null,
      })
    },
  )
})

describe('getProjectContainerWorkspaceId', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await seedProject(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('returns the workspace id for an active project', async () => {
    await expect(getProjectContainerWorkspaceId(db, 'project-a')).resolves.toBe(
      'ws-a',
    )
  })

  test('returns null for a missing project id', async () => {
    await expect(
      getProjectContainerWorkspaceId(db, 'missing-project'),
    ).resolves.toBeNull()
  })

  test('returns null for an archived project', async () => {
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: '2026-05-23T00:00:00.000Z' })
      .where('id', '=', 'project-a')
      .execute()

    await expect(
      getProjectContainerWorkspaceId(db, 'project-a'),
    ).resolves.toBeNull()
  })
})

describe('workspace project lookups', () => {
  let db: Kysely<DB>
  const creator = { id: 'u1', email: 'owner@example.com', emailVerified: true }
  const member = { id: 'u2', email: 'member@example.com', emailVerified: true }
  const admin = { id: 'u3', email: 'admin@example.com', emailVerified: true }

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await seedProject(db)
    await seedUser(db, member)
    await seedUser(db, admin)
    await db
      .updateTable('workspaces')
      .set({ plan: 'team' })
      .where('id', '=', 'ws-a')
      .execute()
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: admin.id,
        role: 'admin',
        status: 'active',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'private' })
      .where('id', '=', 'project-a')
      .execute()
  })

  afterEach(async () => {
    await db.destroy()
  })

  async function lookups(viewer: typeof member) {
    return {
      found: await findWorkspaceProject(db, 'ws-a', 'project-a', viewer),
      foundAnyState: await findWorkspaceProjectAnyState(
        db,
        'ws-a',
        'project-a',
        viewer,
      ),
      listed: (await listWorkspaceProjects(db, 'ws-a', viewer)).map(
        (project) => project.id,
      ),
    }
  }

  test('a member outside the audience cannot look up a private project', async () => {
    expect(await lookups(member)).toEqual({
      found: null,
      foundAnyState: null,
      listed: [],
    })
  })

  test('the creator, an audience member, and an admin can look it up', async () => {
    await seedShareDefault(db, { email: member.email, role: 'viewer' })
    for (const viewer of [creator, member, admin]) {
      expect(await lookups(viewer)).toMatchObject({
        found: { id: 'project-a' },
        foundAnyState: { id: 'project-a' },
        listed: ['project-a'],
      })
    }
  })

  test.each(['free', 'plus'] as const)(
    'on %s, an admin outside the audience can look it up',
    async (plan) => {
      await db
        .updateTable('workspaces')
        .set({ plan })
        .where('id', '=', 'ws-a')
        .execute()
      expect(await lookups(admin)).toMatchObject({
        found: { id: 'project-a' },
        foundAnyState: { id: 'project-a' },
        listed: ['project-a'],
      })
      expect(await lookups(member)).toEqual({
        found: null,
        foundAnyState: null,
        listed: [],
      })
    },
  )

  test('a workspace-visible project stays visible to every member', async () => {
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'workspace' })
      .where('id', '=', 'project-a')
      .execute()
    expect(await lookups(member)).toMatchObject({
      found: { id: 'project-a' },
      foundAnyState: { id: 'project-a' },
      listed: ['project-a'],
    })
  })

  test('the archive list hides an archived private project from members outside the audience', async () => {
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: '2026-05-23T00:00:00.000Z' })
      .where('id', '=', 'project-a')
      .execute()
    const archivedIds = async (viewer: typeof member) =>
      (await listArchivedWorkspaceProjects(db, 'ws-a', viewer)).map(
        (project) => project.id,
      )

    expect(await archivedIds(member)).toEqual([])
    expect(
      await findWorkspaceProjectAnyState(db, 'ws-a', 'project-a', member),
    ).toBeNull()
    expect(await archivedIds(creator)).toEqual(['project-a'])
    expect(
      await findWorkspaceProjectAnyState(db, 'ws-a', 'project-a', creator),
    ).toMatchObject({ id: 'project-a' })
  })
})

describe('canEditProjectContainer', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await seedProject(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('reads only the authorized target row when unrelated containers exist', async () => {
    await seedWorkspaceB(db)
    await seedProjectB(db)
    const returnedRows: unknown[][] = []
    const observedDb = db.withPlugin({
      transformQuery({ node }) {
        return node
      },
      async transformResult({ result }) {
        returnedRows.push(result.rows)
        return result
      },
    })
    const user = { id: 'u1', email: 'owner@example.com', emailVerified: true }

    await expect(
      canEditProjectContainer(observedDb, 'ws-a', 'project-a', user),
    ).resolves.toBe(true)
    expect(returnedRows).toEqual([[{ id: 'project-a' }]])

    await expect(
      canEditProjectContainer(observedDb, 'ws-b', 'project-b', user),
    ).resolves.toBe(false)
    await expect(
      canEditProjectContainer(observedDb, 'ws-a', 'project-b', user),
    ).resolves.toBe(false)
    await expect(
      canEditProjectContainer(observedDb, 'ws-a', 'missing-project', user),
    ).resolves.toBe(false)
    expect(returnedRows).toEqual([[{ id: 'project-a' }], [], [], []])
  })

  test('a creator whose home workspace is another one has no creator authority', async () => {
    await seedWorkspaceB(db)
    await db
      .updateTable('users')
      .set({ workspace_id: 'ws-b' })
      .where('id', '=', 'u1')
      .execute()
    const user = { id: 'u1', email: 'owner@example.com', emailVerified: true }
    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', user),
    ).resolves.toBe(false)
  })

  test('a removed creator with a manager grant cannot edit', async () => {
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'u1',
        role: 'member',
        status: 'removed',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    await seedShareDefault(db, {
      email: 'owner@example.com',
      role: 'manager',
    })
    const user = { id: 'u1', email: 'owner@example.com', emailVerified: true }

    for (const plan of ['free', 'plus', 'team'] as const) {
      await db
        .updateTable('workspaces')
        .set({ plan })
        .where('id', '=', 'ws-a')
        .execute()
      await expect(
        canEditProjectContainer(db, 'ws-a', 'project-a', user),
      ).resolves.toBe(false)
    }
  })

  test('a removed creator cannot archive the project through management loading', async () => {
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'u1',
        role: 'member',
        status: 'removed',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()

    await expect(
      archiveProjectContainer(db, 'ws-a', 'project-a', OWNER),
    ).resolves.toBe('forbidden')
    await expect(
      db
        .selectFrom('artifact_containers')
        .select('archived_at')
        .where('id', '=', 'project-a')
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ archived_at: null })
  })

  test.each(['free', 'plus', 'team'] as const)(
    'allows a workspace admin on a %s workspace',
    async (plan) => {
      await db
        .updateTable('workspaces')
        .set({ plan })
        .where('id', '=', 'ws-a')
        .execute()
      await seedUser(db, {
        id: 'u-admin',
        email: 'admin@example.com',
      })
      await db
        .insertInto('workspace_members')
        .values({
          workspace_id: 'ws-a',
          user_id: 'u-admin',
          role: 'admin',
          status: 'active',
          created_at: '2026-05-22T00:00:00.000Z',
          updated_at: '2026-05-22T00:00:00.000Z',
        })
        .execute()

      await expect(
        canEditProjectContainer(db, 'ws-a', 'project-a', {
          id: 'u-admin',
          email: 'admin@example.com',
          emailVerified: true,
        }),
      ).resolves.toBe(true)
    },
  )

  test('allows a manager in the project workspace', async () => {
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })
    await seedUser(db, {
      id: 'u-manager',
      email: 'Manager@Example.com',
    })

    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', {
        id: 'u-manager',
        email: 'Manager@Example.com',
        emailVerified: true,
      }),
    ).resolves.toBe(true)
  })

  test('allows a manager whose stored email is mixed-case', async () => {
    await seedShareDefault(db, {
      email: 'Manager@Example.com',
      role: 'manager',
    })
    await seedUser(db, { id: 'u-manager', email: 'manager@example.com' })

    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', {
        id: 'u-manager',
        email: 'manager@example.com',
        emailVerified: true,
      }),
    ).resolves.toBe(true)
  })

  test.each([{ plan: 'free' }, { plan: 'plus' }, { plan: 'team' }] as const)(
    'a manager from another workspace cannot edit the project ($plan)',
    async (workspace) => {
      await seedWorkspaceB(db)
      await db
        .insertInto('users')
        .values({
          id: 'u-outside-ws-a',
          email: 'external.manager@partner.com',
          email_verified: 1,
          name: 'External manager',
          image: null,
          created_at: '2026-05-22T00:00:00.000Z',
          updated_at: '2026-05-22T00:00:00.000Z',
          workspace_id: 'ws-b',
          locale: null,
        })
        .execute()
      await seedShareDefault(db, {
        email: 'external.manager@partner.com',
        role: 'manager',
      })
      await db
        .updateTable('workspaces')
        .set(workspace)
        .where('id', '=', 'ws-a')
        .execute()

      await expect(
        canEditProjectContainer(db, 'ws-a', 'project-a', {
          id: 'u-outside-ws-a',
          email: 'External.Manager@partner.com',
          emailVerified: true,
        }),
      ).resolves.toBe(false)
    },
  )

  test('denies contributor and viewer share defaults', async () => {
    await seedShareDefault(db, {
      email: 'contributor@example.com',
      role: 'contributor',
    })
    await seedShareDefault(db, {
      email: 'viewer@example.com',
      role: 'viewer',
    })
    await seedUser(db, { id: 'u-contrib', email: 'contributor@example.com' })
    await seedUser(db, { id: 'u-viewer', email: 'viewer@example.com' })

    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', {
        id: 'u-contrib',
        email: 'contributor@example.com',
        emailVerified: true,
      }),
    ).resolves.toBe(false)
    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', {
        id: 'u-viewer',
        email: 'viewer@example.com',
        emailVerified: true,
      }),
    ).resolves.toBe(false)
  })

  test('denies users who are not creator, admin, or manager', async () => {
    await seedUser(db, {
      id: 'u2',
      email: 'stranger@example.com',
    })

    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', {
        id: 'u2',
        email: 'stranger@example.com',
        emailVerified: true,
      }),
    ).resolves.toBe(false)
  })
})

describe('project roles inside the workspace', () => {
  let db: Kysely<DB>
  const creator = { id: 'u1', email: 'owner@example.com', emailVerified: true }
  const member = {
    id: 'u-member',
    email: 'member@example.com',
    emailVerified: true,
  }

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await seedProject(db)
    await seedUser(db, member)
  })

  afterEach(async () => {
    await db.destroy()
  })

  test.each([{ plan: 'free' }, { plan: 'plus' }, { plan: 'team' }] as const)(
    'the creator promotes a member to manager, who then edits the audience ($plan)',
    async (workspace) => {
      await db
        .updateTable('workspaces')
        .set(workspace)
        .where('id', '=', 'ws-a')
        .execute()
      await saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        creator,
        { addEmails: [member.email] },
        creator.email,
      )

      await expect(
        saveProjectShareDefaultsService(
          db,
          'ws-a',
          'project-a',
          creator,
          { roleChanges: [{ email: member.email, role: 'manager' }] },
          creator.email,
        ),
      ).resolves.toBe('ok')
      await expect(
        canEditProjectContainer(db, 'ws-a', 'project-a', member),
      ).resolves.toBe(true)
      await expect(
        saveProjectShareDefaultsService(
          db,
          'ws-a',
          'project-a',
          member,
          { addEntries: [{ email: 'new@example.com', role: 'contributor' }] },
          creator.email,
        ),
      ).resolves.toBe('ok')
      await expect(
        db
          .selectFrom('project_share_defaults')
          .select(['email', 'role'])
          .orderBy('email')
          .execute(),
      ).resolves.toEqual([
        { email: 'member@example.com', role: 'manager' },
        { email: 'new@example.com', role: 'contributor' },
      ])
    },
  )
})

describe('resolveUploadContainer', () => {
  let db: Kysely<DB>
  const now = '2026-05-22T00:00:00.000Z'
  const poster = {
    id: 'u1',
    email: 'owner@example.com',
    emailVerified: true,
    workspaceId: 'ws-a',
  }

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await seedProject(db)
    await seedWorkspaceB(db)
    await seedProjectB(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('resolves own-workspace project', async () => {
    const result = await resolveUploadContainer(db, poster, 'project-a', now)
    expect(result).toEqual({
      kind: 'ok',
      containerId: 'project-a',
      containerKind: 'project',
      workspaceId: 'ws-a',
    })
  })

  test('resolves inbox when containerId is null', async () => {
    const result = await resolveUploadContainer(db, poster, null, now)
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.containerKind).toBe('inbox')
    expect(result.workspaceId).toBe('ws-a')
  })

  test.each([
    { role: 'contributor', plan: 'plus' },
    { role: 'contributor', plan: 'team' },
    { role: 'manager', plan: 'plus' },
    { role: 'manager', plan: 'team' },
  ] as const)(
    'rejects a cross-workspace project for a $role on $plan',
    async ({ role, plan }) => {
      await db
        .updateTable('workspaces')
        .set({ plan })
        .where('id', '=', 'ws-b')
        .execute()
      await seedShareDefaultForProject(db, {
        projectContainerId: 'project-b',
        email: 'owner@example.com',
        role,
      })

      const result = await resolveUploadContainer(db, poster, 'project-b', now)
      expect(result).toEqual({ kind: 'invalid-container' })
    },
  )

  test('rejects cross-workspace project for viewer', async () => {
    await seedShareDefaultForProject(db, {
      projectContainerId: 'project-b',
      email: 'owner@example.com',
      role: 'viewer',
    })

    const result = await resolveUploadContainer(db, poster, 'project-b', now)
    expect(result).toEqual({ kind: 'invalid-container' })
  })

  test('rejects cross-workspace project when poster is not a share default', async () => {
    const result = await resolveUploadContainer(db, poster, 'project-b', now)
    expect(result).toEqual({ kind: 'invalid-container' })
  })

  test('rejects unknown containerId', async () => {
    const result = await resolveUploadContainer(
      db,
      poster,
      'missing-project',
      now,
    )
    expect(result).toEqual({ kind: 'invalid-container' })
  })

  test('rejects archived cross-workspace project even for contributor', async () => {
    await seedShareDefaultForProject(db, {
      projectContainerId: 'project-b',
      email: 'owner@example.com',
      role: 'contributor',
    })
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: '2026-05-23T00:00:00.000Z' })
      .where('id', '=', 'project-b')
      .execute()

    const result = await resolveUploadContainer(db, poster, 'project-b', now)
    expect(result).toEqual({ kind: 'invalid-container' })
  })
})

describe('createProjectContainer plan limits', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  async function seedProjects(count: number) {
    for (let index = 0; index < count; index += 1) {
      await db
        .insertInto('artifact_containers')
        .values({
          id: `project-${index}`,
          workspace_id: 'ws-a',
          kind: 'project',
          owner_user_id: null,
          created_by_id: 'u1',
          name: `Project ${index}`,
          description: null,
          archived_at: null,
          created_at: '2026-05-22T00:00:00.000Z',
          updated_at: '2026-05-22T00:00:00.000Z',
        })
        .execute()
    }
  }

  test('allows the fifth free project and rejects the sixth', async () => {
    await seedProjects(4)
    await expect(
      createProjectContainer(db, 'ws-a', 'u1', {
        name: 'Fifth',
        description: null,
        baseVisibility: 'workspace',
      }),
    ).resolves.toEqual({ kind: 'ok', id: expect.any(String) })

    await expect(
      createProjectContainer(db, 'ws-a', 'u1', {
        name: 'Sixth',
        description: null,
        baseVisibility: 'workspace',
      }),
    ).resolves.toEqual({
      kind: 'project-limit-reached',
      limit: 5,
      billingWorkspaceId: 'ws-a',
      observedPlan: 'free',
    })
  })

  test('allows the twentieth plus project and rejects the twenty-first', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus' })
      .where('id', '=', 'ws-a')
      .execute()
    await seedProjects(19)
    await expect(
      createProjectContainer(db, 'ws-a', 'u1', {
        name: 'Twentieth',
        description: null,
        baseVisibility: 'workspace',
      }),
    ).resolves.toEqual({ kind: 'ok', id: expect.any(String) })

    await expect(
      createProjectContainer(db, 'ws-a', 'u1', {
        name: 'Twenty-first',
        description: null,
        baseVisibility: 'workspace',
      }),
    ).resolves.toEqual({
      kind: 'project-limit-reached',
      limit: 20,
      billingWorkspaceId: 'ws-a',
      observedPlan: 'plus',
    })
  })

  test('does not limit team workspaces', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'team' })
      .where('id', '=', 'ws-a')
      .execute()
    await seedProjects(25)
    await expect(
      createProjectContainer(db, 'ws-a', 'u1', {
        name: 'Twenty-sixth',
        description: null,
        baseVisibility: 'workspace',
      }),
    ).resolves.toEqual({ kind: 'ok', id: expect.any(String) })
  })

  test('does not count archived projects toward the limit', async () => {
    await seedProjects(5)
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: '2026-05-23T00:00:00.000Z' })
      .where('id', '=', 'project-0')
      .execute()

    await expect(
      createProjectContainer(db, 'ws-a', 'u1', {
        name: 'Replacement',
        description: null,
        baseVisibility: 'workspace',
      }),
    ).resolves.toEqual({ kind: 'ok', id: expect.any(String) })
  })
})

describe('unarchiveProjectContainer plan limits', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  async function seedProjects(count: number, archivedIndex?: number) {
    for (let index = 0; index < count; index += 1) {
      await db
        .insertInto('artifact_containers')
        .values({
          id: `project-${index}`,
          workspace_id: 'ws-a',
          kind: 'project',
          owner_user_id: null,
          created_by_id: 'u1',
          name: `Project ${index}`,
          description: null,
          archived_at:
            archivedIndex === index ? '2026-05-23T00:00:00.000Z' : null,
          created_at: '2026-05-22T00:00:00.000Z',
          updated_at: '2026-05-22T00:00:00.000Z',
        })
        .execute()
    }
  }

  test('rejects unarchive when the active project limit is reached', async () => {
    await seedProjects(6, 0)
    await expect(
      unarchiveProjectContainer(db, 'ws-a', 'project-0', OWNER),
    ).resolves.toEqual({
      kind: 'project-limit-reached',
      limit: 5,
      billingWorkspaceId: 'ws-a',
      observedPlan: 'free',
    })
    expect(
      await db
        .selectFrom('artifact_containers')
        .select('archived_at')
        .where('id', '=', 'project-0')
        .executeTakeFirst(),
    ).toMatchObject({ archived_at: '2026-05-23T00:00:00.000Z' })
  })

  test('unarchives when below the active project limit', async () => {
    await seedProjects(5, 0)
    await expect(
      unarchiveProjectContainer(db, 'ws-a', 'project-0', OWNER),
    ).resolves.toBe('ok')
    expect(
      await db
        .selectFrom('artifact_containers')
        .select('archived_at')
        .where('id', '=', 'project-0')
        .executeTakeFirst(),
    ).toMatchObject({ archived_at: null })
  })

  test('does not limit team workspaces', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'team' })
      .where('id', '=', 'ws-a')
      .execute()
    for (let index = 0; index < 25; index += 1) {
      await db
        .insertInto('artifact_containers')
        .values({
          id: `project-${index}`,
          workspace_id: 'ws-a',
          kind: 'project',
          owner_user_id: null,
          created_by_id: 'u1',
          name: `Project ${index}`,
          description: null,
          archived_at: index === 0 ? '2026-05-23T00:00:00.000Z' : null,
          created_at: '2026-05-22T00:00:00.000Z',
          updated_at: '2026-05-22T00:00:00.000Z',
        })
        .execute()
    }

    await expect(
      unarchiveProjectContainer(db, 'ws-a', 'project-0', OWNER),
    ).resolves.toBe('ok')
  })
})

describe('bot grant guard', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await seedProject(db)
    await db
      .insertInto('users')
      .values({
        id: 'bot1',
        email: 'bot-abc@bots.artifactshare.invalid',
        email_verified: 1,
        name: 'Bot',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
        workspace_id: 'ws-a',
        kind: 'bot',
      })
      .execute()
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'bot1',
        role: 'member',
        status: 'active',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('grants viewer and contributor to an active bot', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus' })
      .where('id', '=', 'ws-a')
      .execute()
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [
          { email: 'bot-abc@bots.artifactshare.invalid', role: 'contributor' },
        ],
      }),
    ).resolves.toBe('ok')
  })

  test('rejects manager role for a bot', async () => {
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [
          { email: 'bot-abc@bots.artifactshare.invalid', role: 'manager' },
        ],
      }),
    ).resolves.toBe('bot-grant-role-invalid')
  })

  test('rejects grants to a stopped bot even by directly typed email', async () => {
    await db
      .updateTable('users')
      .set({ bot_stopped_at: '2026-06-01T00:00:00.000Z' })
      .where('id', '=', 'bot1')
      .execute()
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: ['bot-abc@bots.artifactshare.invalid'],
      }),
    ).resolves.toBe('bot-stopped-grant-rejected')
    const rows = await db
      .selectFrom('project_share_defaults')
      .select('email')
      .execute()
    expect(rows).toHaveLength(0)
  })

  test('rejects grants to a bot from another workspace', async () => {
    // Move the bot's host workspace: grant into ws-a must be rejected.
    await db
      .insertInto('workspaces')
      .values({
        id: 'ws-b',
        hd: null,
        name: 'Other',
        created_at: '2026-05-22T00:00:00.000Z',
        plan: 'team',
      })
      .execute()
    await db
      .deleteFrom('workspace_members')
      .where('user_id', '=', 'bot1')
      .execute()
    // users.kind is immutable but workspace_id is not.
    await db
      .updateTable('users')
      .set({ workspace_id: 'ws-b' })
      .where('id', '=', 'bot1')
      .execute()
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: ['bot-abc@bots.artifactshare.invalid'],
      }),
    ).resolves.toBe('bot-grant-workspace-invalid')
  })
})

describe('project share-default atomic authorization', () => {
  const sqliteRef = {
    current: null as DatabaseSync | null,
    beforeNextBatch: null as (() => void | Promise<void>) | null,
  }
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.beforeNextBatch = null
    await seedWorkspace(db)
    await seedProject(db)
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  async function seedAtomicBot() {
    await db
      .insertInto('users')
      .values({
        id: 'bot-atomic',
        email: 'bot-atomic@bots.artifactshare.invalid',
        email_verified: 1,
        name: 'Atomic bot',
        created_at: '2026-09-17T00:00:00.000Z',
        updated_at: '2026-09-17T00:00:00.000Z',
        workspace_id: 'ws-a',
        kind: 'bot',
      })
      .execute()
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'bot-atomic',
        role: 'member',
        status: 'active',
        created_at: '2026-09-17T00:00:00.000Z',
        updated_at: '2026-09-17T00:00:00.000Z',
      })
      .execute()
  }

  test('keeps viewer mutations and drops normalized non-viewer no-ops', async () => {
    await seedShareDefault(db, {
      email: 'existing@example.com',
      role: 'viewer',
    })
    await seedShareDefault(db, { email: 'remove@example.com', role: 'viewer' })
    await expect(
      saveProjectShareDefaults(
        db,
        'ws-a',
        'project-a',
        'u1',
        {
          addEmails: ['viewer@example.com'],
          addEntries: [
            { email: 'existing@example.com', role: 'manager' },
            { email: 'owner@example.com', role: 'manager' },
            { email: 'invalid', role: 'manager' },
            { email: 'overridden@example.com', role: 'contributor' },
          ],
          removeEmails: ['remove@example.com'],
          roleChanges: [
            { email: 'missing@example.com', role: 'manager' },
            { email: 'remove@example.com', role: 'manager' },
            { email: 'overridden@example.com', role: 'viewer' },
          ],
        },
        'owner@example.com',
      ),
    ).resolves.toBe('ok')
    await expect(
      db
        .selectFrom('project_share_defaults')
        .select(['email', 'role'])
        .orderBy('email')
        .execute(),
    ).resolves.toEqual([
      { email: 'existing@example.com', role: 'viewer' },
      { email: 'overridden@example.com', role: 'viewer' },
      { email: 'viewer@example.com', role: 'contributor' },
    ])
  })

  test('refuses audience edits from a creator whose home workspace is another one', async () => {
    await seedWorkspaceB(db)
    await db
      .updateTable('users')
      .set({ workspace_id: 'ws-b' })
      .where('id', '=', 'u1')
      .execute()

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        { addEmails: ['human@example.com'] },
        'owner@example.com',
      ),
    ).resolves.toBe('forbidden')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('refuses every mutation when creator access is removed before the batch', async () => {
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('workspace_members')
        .values({
          workspace_id: 'ws-a',
          user_id: 'u1',
          role: 'member',
          status: 'removed',
          created_at: '2026-09-17T00:00:00.000Z',
          updated_at: '2026-09-17T00:00:00.000Z',
        })
        .execute()
    }

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        { addEmails: ['human@example.com'] },
        'owner@example.com',
      ),
    ).resolves.toBe('forbidden')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('suppresses human mutations when a targeted bot stops before the batch', async () => {
    await seedAtomicBot()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('users')
        .set({ bot_stopped_at: '2026-09-17T01:00:00.000Z' })
        .where('id', '=', 'bot-atomic')
        .execute()
    }

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        {
          addEmails: [
            'human@example.com',
            'bot-atomic@bots.artifactshare.invalid',
          ],
        },
        'owner@example.com',
      ),
    ).resolves.toBe('bot-stopped-grant-rejected')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('preserves the workspace error when a targeted bot moves before the batch', async () => {
    await seedAtomicBot()
    await seedWorkspaceB(db)
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('users')
        .set({ workspace_id: 'ws-b' })
        .where('id', '=', 'bot-atomic')
        .execute()
    }

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        {
          addEmails: [
            'human@example.com',
            'bot-atomic@bots.artifactshare.invalid',
          ],
        },
        'owner@example.com',
      ),
    ).resolves.toBe('bot-grant-workspace-invalid')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('refuses every mutation when a targeted bot membership is removed before the batch', async () => {
    await seedAtomicBot()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('workspace_members')
        .set({ status: 'removed' })
        .where('workspace_id', '=', 'ws-a')
        .where('user_id', '=', 'bot-atomic')
        .execute()
    }

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        {
          addEmails: [
            'human@example.com',
            'bot-atomic@bots.artifactshare.invalid',
          ],
        },
        'owner@example.com',
      ),
    ).resolves.toBe('grant-target-invalid')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test.each([
    ['viewer', 'contributor', 'viewer', 'keep', false],
    ['contributor', 'viewer', 'contributor', 'keep', false],
    ['viewer', 'contributor', 'contributor', 'keep', false],
    ['viewer', 'contributor', 'viewer', 'remove', false],
    ['viewer', 'contributor', 'viewer', 'demote', false],
    ['viewer', 'contributor', 'manager', 'remove', false],
    ['viewer', 'contributor', 'viewer', 'remove', true],
  ] as const)(
    'handles bot add %s/change %s racing with %s before the role precheck (manager %s, noncanonical %s)',
    async (addRole, finalRole, racingRole, selfChange, noncanonical) => {
      await seedAtomicBot()
      await db
        .updateTable('workspaces')
        .set({ plan: 'plus' })
        .where('id', '=', 'ws-a')
        .execute()
      await seedUser(db, {
        id: 'manager-atomic',
        email: 'manager@example.com',
      })
      await seedShareDefault(db, {
        email: 'manager@example.com',
        role: 'manager',
      })
      await seedShareDefault(db, {
        email: 'human@example.com',
        role: 'viewer',
      })
      const botEmail = 'bot-atomic@bots.artifactshare.invalid'
      const sqlite = sqliteRef.current!
      const prepare = sqlite.prepare.bind(sqlite)
      let existingRead = false
      let injected = false
      let beforeSave: unknown[] = []
      const prepareSpy = vi
        .spyOn(sqlite, 'prepare')
        .mockImplementation((query) => {
          if (
            query ===
            'select "email" from "project_share_defaults" where "project_container_id" = ?'
          ) {
            expect(
              prepare(
                'SELECT email FROM project_share_defaults WHERE email = ?',
              ).all(botEmail),
            ).toEqual([])
            existingRead = true
          }
          if (
            !injected &&
            query.startsWith('select "email" from "project_share_defaults"') &&
            query.includes('lower(')
          ) {
            expect(existingRead).toBe(true)
            injected = true
            prepare(`INSERT INTO project_share_defaults
            (id, project_container_id, email, role, created_by_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
              'racing-bot-grant',
              'project-a',
              noncanonical ? botEmail.toUpperCase() : botEmail,
              racingRole,
              'u1',
              '2026-09-17T00:00:00.000Z',
              '2026-09-17T00:00:00.000Z',
            )
            beforeSave = prepare(
              'SELECT * FROM project_share_defaults ORDER BY email',
            ).all()
          }
          return prepare(query)
        })
      const refused = racingRole === 'manager' || noncanonical
      try {
        await expect(
          saveProjectShareDefaultsService(
            db,
            'ws-a',
            'project-a',
            {
              id: 'manager-atomic',
              email: 'manager@example.com',
              emailVerified: true,
            },
            {
              addEntries: [{ email: botEmail, role: addRole }],
              removeEmails:
                selfChange === 'remove' ? ['manager@example.com'] : [],
              roleChanges: [
                { email: botEmail, role: finalRole },
                { email: 'human@example.com', role: 'contributor' },
                ...(selfChange === 'demote'
                  ? [{ email: 'manager@example.com', role: 'viewer' as const }]
                  : []),
              ],
            },
            'owner@example.com',
          ),
        ).resolves.toBe(refused ? 'grant-target-invalid' : 'ok')
        expect(injected).toBe(true)
        if (refused) {
          expect(
            prepare(
              'SELECT * FROM project_share_defaults ORDER BY email',
            ).all(),
          ).toEqual(beforeSave)
        } else {
          await expect(
            db
              .selectFrom('project_share_defaults')
              .select(['email', 'role'])
              .orderBy('email')
              .execute(),
          ).resolves.toEqual([
            { email: botEmail, role: finalRole },
            { email: 'human@example.com', role: 'contributor' },
            ...(selfChange === 'remove'
              ? []
              : [
                  {
                    email: 'manager@example.com',
                    role: selfChange === 'demote' ? 'viewer' : 'manager',
                  },
                ]),
          ])
        }
      } finally {
        prepareSpy.mockRestore()
      }
    },
  )

  test('refuses every mutation when a different bot role wins the insert race', async () => {
    await seedAtomicBot()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('project_share_defaults')
        .values({
          id: 'racing-bot-grant',
          project_container_id: 'project-a',
          email: 'bot-atomic@bots.artifactshare.invalid',
          role: 'viewer',
          display_name: null,
          created_by_id: 'u1',
          created_at: '2026-09-17T00:00:00.000Z',
          updated_at: '2026-09-17T00:00:00.000Z',
        })
        .execute()
    }

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        {
          addEmails: ['human@example.com'],
          addEntries: [
            {
              email: 'bot-atomic@bots.artifactshare.invalid',
              role: 'contributor',
            },
          ],
        },
        'owner@example.com',
      ),
    ).resolves.toBe('grant-target-invalid')
    await expect(
      db
        .selectFrom('project_share_defaults')
        .select(['email', 'role'])
        .execute(),
    ).resolves.toEqual([
      {
        email: 'bot-atomic@bots.artifactshare.invalid',
        role: 'viewer',
      },
    ])
  })

  test('refuses every mutation when team-admin authority is demoted before the batch', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'team' })
      .where('id', '=', 'ws-a')
      .execute()
    await seedUser(db, { id: 'admin-atomic', email: 'admin@example.com' })
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'admin-atomic',
        role: 'admin',
        status: 'active',
        created_at: '2026-09-17T00:00:00.000Z',
        updated_at: '2026-09-17T00:00:00.000Z',
      })
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('workspace_members')
        .set({ role: 'member' })
        .where('workspace_id', '=', 'ws-a')
        .where('user_id', '=', 'admin-atomic')
        .execute()
    }

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        {
          id: 'admin-atomic',
          email: 'admin@example.com',
          emailVerified: true,
        },
        { addEmails: ['human@example.com'] },
        'owner@example.com',
      ),
    ).resolves.toBe('forbidden')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('refuses a manager save when the manager grant is removed before the batch', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus' })
      .where('id', '=', 'ws-a')
      .execute()
    await seedUser(db, { id: 'manager-atomic', email: 'manager@example.com' })
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })
    sqliteRef.beforeNextBatch = async () => {
      await db
        .deleteFrom('project_share_defaults')
        .where('project_container_id', '=', 'project-a')
        .where('email', '=', 'manager@example.com')
        .execute()
    }

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        {
          id: 'manager-atomic',
          email: 'manager@example.com',
          emailVerified: true,
        },
        { addEmails: ['human@example.com'] },
        'owner@example.com',
      ),
    ).resolves.toBe('forbidden')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test.each([
    { manager: 'in the project workspace', home: 'ws-a', saved: true },
    { manager: 'from another workspace', home: 'ws-b', saved: false },
  ] as const)(
    'a manager $manager saves the audience only from inside the workspace',
    async ({ home, saved }) => {
      await db
        .updateTable('workspaces')
        .set({ plan: 'plus' })
        .where('id', '=', 'ws-a')
        .execute()
      await seedWorkspaceB(db)
      await seedUser(db, {
        id: 'manager-atomic',
        email: 'manager@example.com',
      })
      await db
        .updateTable('users')
        .set({ workspace_id: home })
        .where('id', '=', 'manager-atomic')
        .execute()
      await seedShareDefault(db, {
        email: 'manager@example.com',
        role: 'manager',
      })

      await expect(
        saveProjectShareDefaultsService(
          db,
          'ws-a',
          'project-a',
          {
            id: 'manager-atomic',
            email: 'manager@example.com',
            emailVerified: true,
          },
          { addEmails: ['human@example.com'] },
          'owner@example.com',
        ),
      ).resolves.toBe(saved ? 'ok' : 'forbidden')
      await expect(
        db
          .selectFrom('project_share_defaults')
          .select(['email', 'role'])
          .orderBy('email')
          .execute(),
      ).resolves.toEqual([
        ...(saved ? [{ email: 'human@example.com', role: 'contributor' }] : []),
        { email: 'manager@example.com', role: 'manager' },
      ])
    },
  )

  test('refuses a revoked creator even with a manager grant', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus' })
      .where('id', '=', 'ws-a')
      .execute()
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'u1',
        role: 'member',
        status: 'removed',
        created_at: '2026-09-17T00:00:00.000Z',
        updated_at: '2026-09-17T00:00:00.000Z',
      })
      .execute()
    await seedShareDefault(db, {
      email: 'owner@example.com',
      role: 'manager',
    })

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        { addEmails: ['human@example.com'] },
        null,
      ),
    ).resolves.toBe('forbidden')
    await expect(
      db
        .selectFrom('project_share_defaults')
        .select(['email', 'role'])
        .orderBy('email')
        .execute(),
    ).resolves.toEqual([{ email: 'owner@example.com', role: 'manager' }])
  })

  test('applies other writes before a manager removes their own authority', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus' })
      .where('id', '=', 'ws-a')
      .execute()
    await seedUser(db, { id: 'manager-atomic', email: 'manager@example.com' })
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })

    await expect(
      saveProjectShareDefaultsService(
        db,
        'ws-a',
        'project-a',
        {
          id: 'manager-atomic',
          email: 'manager@example.com',
          emailVerified: true,
        },
        {
          addEmails: ['human@example.com'],
          removeEmails: ['manager@example.com'],
        },
        'owner@example.com',
      ),
    ).resolves.toBe('ok')
    await expect(
      db
        .selectFrom('project_share_defaults')
        .select('email')
        .orderBy('email')
        .execute(),
    ).resolves.toEqual([{ email: 'human@example.com' }])
  })
})

async function seedWorkspace(db: Kysely<DB>) {
  await db
    .insertInto('workspaces')
    .values({
      id: 'ws-a',
      hd: 'example.com',
      name: 'Example',
      created_at: '2026-05-22T00:00:00.000Z',
      plan: 'free',
      storage_used_bytes: 0,
      storage_updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
  await db
    .insertInto('users')
    .values({
      id: 'u1',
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
}

async function seedProject(db: Kysely<DB>) {
  await db
    .insertInto('artifact_containers')
    .values({
      id: 'project-a',
      workspace_id: 'ws-a',
      kind: 'project',
      owner_user_id: null,
      created_by_id: 'u1',
      name: 'Project A',
      description: null,
      archived_at: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

async function seedUser(
  db: Kysely<DB>,
  input: { id: string; email: string; workspaceId?: string },
) {
  await db
    .insertInto('users')
    .values({
      id: input.id,
      email: input.email,
      email_verified: 1,
      name: input.id,
      image: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      workspace_id: input.workspaceId ?? 'ws-a',
      locale: null,
    })
    .execute()
}

async function seedShareDefault(
  db: Kysely<DB>,
  input: { email: string; role: 'viewer' | 'contributor' | 'manager' },
) {
  await seedShareDefaultForProject(db, {
    projectContainerId: 'project-a',
    email: input.email,
    role: input.role,
  })
}

async function seedMaxShareDefaults(db: Kysely<DB>) {
  const rows = Array.from({ length: MAX_GRANT_EMAILS }, (_, index) => ({
    id: `default-${index}`,
    project_container_id: 'project-a',
    email: `person-${index}@example.com`,
    role: 'viewer' as const,
    display_name: null,
    created_by_id: 'u1',
    created_at: '2026-05-22T00:00:00.000Z',
    updated_at: '2026-05-22T00:00:00.000Z',
  }))
  for (let index = 0; index < rows.length; index += 12) {
    await db
      .insertInto('project_share_defaults')
      .values(rows.slice(index, index + 12))
      .execute()
  }
}

async function seedWorkspaceB(db: Kysely<DB>) {
  await db
    .insertInto('workspaces')
    .values({
      id: 'ws-b',
      hd: 'other.example.com',
      name: 'Other Org',
      created_at: '2026-05-22T00:00:00.000Z',
      plan: 'free',
      storage_used_bytes: 0,
      storage_updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

async function seedProjectB(db: Kysely<DB>) {
  await db
    .insertInto('artifact_containers')
    .values({
      id: 'project-b',
      workspace_id: 'ws-b',
      kind: 'project',
      owner_user_id: null,
      created_by_id: null,
      name: 'Project B',
      description: null,
      archived_at: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

async function seedShareDefaultForProject(
  db: Kysely<DB>,
  input: {
    projectContainerId: string
    email: string
    role: 'viewer' | 'contributor' | 'manager'
  },
) {
  await db
    .insertInto('project_share_defaults')
    .values({
      id: `default-${input.projectContainerId}-${input.email}`,
      project_container_id: input.projectContainerId,
      email: input.email,
      role: input.role,
      display_name: null,
      created_by_id: 'u1',
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

describe('live destination placement policy', () => {
  let db: Kysely<DB>
  const now = '2026-09-17T00:00:00.000Z'
  const actor = {
    id: 'u2',
    email: 'poster@example.com',
    emailVerified: true,
    workspaceId: 'ws-a',
  }
  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    await seedWorkspace(db)
    await seedProject(db)
    await seedUser(db, { id: actor.id, email: actor.email })
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'private' })
      .where('id', '=', 'project-a')
      .execute()
  })
  afterEach(async () => {
    await db.destroy()
  })

  test.each([
    ['creator', 'free', null, null, true, false, false, true],
    ['team owner', 'team', 'owner', null, true, false, false, true],
    ['team admin', 'team', 'admin', null, true, false, false, true],
    ['free owner', 'free', 'owner', null, true, false, false, true],
    ['free admin', 'free', 'admin', null, true, false, false, true],
    ['plus admin', 'plus', 'admin', null, true, false, false, true],
    ['unrelated', 'team', 'member', null, true, false, false, false],
    ['viewer', 'team', 'member', 'viewer', true, false, false, false],
    ['contributor', 'free', 'member', 'contributor', true, false, false, true],
    ['manager', 'plus', 'member', 'manager', true, false, false, true],
    ['unverified', 'team', 'member', 'contributor', false, false, false, false],
    [
      'removed contributor',
      'team',
      'member',
      'contributor',
      true,
      true,
      false,
      false,
    ],
    ['removed creator', 'team', 'member', null, true, true, false, false],
    ['archived creator', 'team', null, null, true, false, true, false],
    ['archived admin', 'team', 'admin', null, true, false, true, false],
  ] as const)(
    '%s: discovery and upload agree',
    async (
      name,
      plan,
      memberRole,
      grantRole,
      verified,
      removed,
      archived,
      allowed,
    ) => {
      await db
        .updateTable('workspaces')
        .set({ plan })
        .where('id', '=', 'ws-a')
        .execute()
      if (name.includes('creator'))
        await db
          .updateTable('artifact_containers')
          .set({ created_by_id: actor.id })
          .where('id', '=', 'project-a')
          .execute()
      if (archived)
        await db
          .updateTable('artifact_containers')
          .set({ archived_at: now })
          .where('id', '=', 'project-a')
          .execute()
      await db
        .updateTable('users')
        .set({ email_verified: verified ? 1 : 0 })
        .where('id', '=', actor.id)
        .execute()
      if (memberRole)
        await db
          .insertInto('workspace_members')
          .values({
            workspace_id: 'ws-a',
            user_id: actor.id,
            role: memberRole,
            status: removed ? 'removed' : 'active',
            created_at: now,
            updated_at: now,
          })
          .execute()
      if (grantRole)
        await seedShareDefault(db, {
          email: actor.email.toUpperCase(),
          role: grantRole,
        })
      expect(
        (await resolveUploadContainer(db, actor, 'project-a', now)).kind,
      ).toBe(allowed ? 'ok' : 'invalid-container')
      expect(
        (await listPlacementProjects(db, actor.workspaceId, actor)).map(
          (p) => p.id,
        ),
      ).toEqual(allowed ? ['project-a'] : [])
      if (!allowed)
        expect(
          await resolveUploadContainer(db, actor, 'project-a', now),
        ).toEqual(await resolveUploadContainer(db, actor, 'unknown', now))
      const restricted = await db
        .selectNoFrom(
          sql<number>`CASE WHEN ${projectPlacementSql(actor, 'project-a', true)} THEN 1 ELSE 0 END`.as(
            'allowed',
          ),
        )
        .executeTakeFirstOrThrow()
      expect(restricted.allowed).toBe(allowed && grantRole !== null ? 1 : 0)
    },
  )

  test('stable-key resolution cannot authorize its destination', async () => {
    expect(
      await resolveArtifactKey(
        db,
        actor,
        'project-a',
        'stable-key',
        'single_file',
      ),
    ).toEqual({ kind: 'invalid-container' })
    await seedShareDefault(db, { email: actor.email, role: 'contributor' })
    expect(
      await resolveArtifactKey(
        db,
        actor,
        'project-a',
        'stable-key',
        'single_file',
      ),
    ).toEqual({ kind: 'create', containerId: 'project-a' })
    await db
      .updateTable('users')
      .set({ email_verified: 0 })
      .where('id', '=', actor.id)
      .execute()
    expect(
      await resolveArtifactKey(
        db,
        actor,
        'project-a',
        'stable-key',
        'single_file',
      ),
    ).toEqual({ kind: 'invalid-container' })
  })

  test('a live email change cannot claim the old contributor grant', async () => {
    await seedShareDefault(db, { email: actor.email, role: 'contributor' })
    expect(
      (await resolveUploadContainer(db, actor, 'project-a', now)).kind,
    ).toBe('ok')
    await db
      .updateTable('users')
      .set({ email: 'changed@example.com' })
      .where('id', '=', actor.id)
      .execute()
    expect(await resolveUploadContainer(db, actor, 'project-a', now)).toEqual({
      kind: 'invalid-container',
    })
  })

  test('workspace-public placement still requires non-revoked membership', async () => {
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'workspace' })
      .where('id', '=', 'project-a')
      .execute()
    expect(
      (await resolveUploadContainer(db, actor, 'project-a', now)).kind,
    ).toBe('ok')
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: actor.id,
        role: 'member',
        status: 'removed',
        created_at: now,
        updated_at: now,
      })
      .execute()
    expect(await resolveUploadContainer(db, actor, 'project-a', now)).toEqual({
      kind: 'invalid-container',
    })
  })
})
