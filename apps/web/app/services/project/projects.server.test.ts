import { resolveArtifactKey } from '../artifact/artifact-keys.server'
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
  lookupProjectShareDefaultUsers,
  saveProjectShareDefaults as saveProjectShareDefaultsService,
} from './project-share-defaults.server'
import {
  resolveUploadContainer,
  listPlacementProjects,
} from './project-placement.server'
import { projectPlacementSql } from '~/modules/access'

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
  options?: Parameters<typeof saveProjectShareDefaultsService>[6],
) {
  return saveProjectShareDefaultsService(
    db,
    workspaceId,
    projectId,
    { id: 'u1', email: 'owner@example.com', emailVerified: true },
    payload,
    ownerEmail,
    options,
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
      .set({ plan: 'plus', external_posting_enabled: 1 })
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

  test('addEmails still defaults new entries to viewer', async () => {
    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEmails: ['v@example.com'],
      }),
    ).resolves.toBe('ok')

    const row = await getDefaultRow('v@example.com')
    expect(row?.role).toBe('viewer')
  })

  test('roleChanges update the role without resetting created_at', async () => {
    await saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
      addEmails: ['role@example.com'],
    })
    const before = await getDefaultRow('role@example.com')
    expect(before?.role).toBe('viewer')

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
    expect((await getDefaultRow('existing@example.com'))?.role).toBe('viewer')

    await expect(
      saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
        addEntries: [{ email: 'existing@example.com', role: 'manager' }],
      }),
    ).resolves.toBe('ok')

    expect((await getDefaultRow('existing@example.com'))?.role).toBe('viewer')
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
        },
        { email: 'stranger@example.com', user: null },
      ],
    })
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

  test('lookupProjectShareDefaultUsers allows managers when managerRoleEnabled is true', async () => {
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
      { managerRoleEnabled: true },
    )
    expect(result.kind).toBe('ok')
  })

  test('lookupProjectShareDefaultUsers denies managers when managerRoleEnabled is false or omitted', async () => {
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })
    await seedUser(db, {
      id: 'u-manager',
      email: 'manager@example.com',
    })
    const user = {
      id: 'u-manager',
      email: 'manager@example.com',
      emailVerified: true,
    }

    await expect(
      lookupProjectShareDefaultUsers(db, 'ws-a', 'project-a', user, [
        'owner@example.com',
      ]),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      lookupProjectShareDefaultUsers(
        db,
        'ws-a',
        'project-a',
        user,
        ['owner@example.com'],
        { managerRoleEnabled: false },
      ),
    ).resolves.toEqual({ kind: 'not-found' })
  })

  test('saveProjectShareDefaults rejects non-viewer addEntries when allowNonViewerRoles is false', async () => {
    await expect(
      saveProjectShareDefaults(
        db,
        'ws-a',
        'project-a',
        'u1',
        { addEntries: [{ email: 'c@example.com', role: 'contributor' }] },
        undefined,
        { allowNonViewerRoles: false },
      ),
    ).resolves.toBe('role-not-allowed')
    expect(await listEmails()).toEqual([])
  })

  test('saveProjectShareDefaults rejects non-viewer roleChanges when allowNonViewerRoles is false', async () => {
    await saveProjectShareDefaults(db, 'ws-a', 'project-a', 'u1', {
      addEmails: ['v@example.com'],
    })
    await expect(
      saveProjectShareDefaults(
        db,
        'ws-a',
        'project-a',
        'u1',
        { roleChanges: [{ email: 'v@example.com', role: 'manager' }] },
        undefined,
        { allowNonViewerRoles: false },
      ),
    ).resolves.toBe('role-not-allowed')
    expect((await getDefaultRow('v@example.com'))?.role).toBe('viewer')
  })

  test('saveProjectShareDefaults allows viewer addEmails when allowNonViewerRoles is false', async () => {
    await expect(
      saveProjectShareDefaults(
        db,
        'ws-a',
        'project-a',
        'u1',
        { addEmails: ['v@example.com'] },
        undefined,
        { allowNonViewerRoles: false },
      ),
    ).resolves.toBe('ok')
    expect(await listEmails()).toEqual(['v@example.com'])
  })

  test('saveProjectShareDefaults allows non-viewer addEntries when allowNonViewerRoles is true', async () => {
    await expect(
      saveProjectShareDefaults(
        db,
        'ws-a',
        'project-a',
        'u1',
        { addEntries: [{ email: 'c@example.com', role: 'contributor' }] },
        undefined,
        { allowNonViewerRoles: true },
      ),
    ).resolves.toBe('ok')
    expect((await getDefaultRow('c@example.com'))?.role).toBe('contributor')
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
        unarchiveProjectContainer(racingDb, 'ws-a', 'project-a', 'u1'),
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

  test('the creator, an audience member, and a Team admin can look it up', async () => {
    await seedShareDefault(db, { email: member.email, role: 'viewer' })
    for (const viewer of [creator, member, admin]) {
      expect(await lookups(viewer)).toMatchObject({
        found: { id: 'project-a' },
        foundAnyState: { id: 'project-a' },
        listed: ['project-a'],
      })
    }
  })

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

  test('allows the project creator regardless of managerRoleEnabled', async () => {
    const user = { id: 'u1', email: 'owner@example.com', emailVerified: true }
    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', user),
    ).resolves.toBe(true)
    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', user, {
        managerRoleEnabled: false,
      }),
    ).resolves.toBe(true)
    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', user, {
        managerRoleEnabled: true,
      }),
    ).resolves.toBe(true)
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
      canEditProjectContainer(db, 'ws-a', 'project-a', user, {
        managerRoleEnabled: true,
      }),
    ).resolves.toBe(false)
  })

  test('revoking the creator removes creator access but keeps a separate manager path', async () => {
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

    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', {
        id: 'u1',
        email: 'owner@example.com',
        emailVerified: true,
      }),
    ).resolves.toBe(false)
    await expect(
      canEditProjectContainer(
        db,
        'ws-a',
        'project-a',
        { id: 'u1', email: 'owner@example.com', emailVerified: true },
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe(true)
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
      archiveProjectContainer(db, 'ws-a', 'project-a', 'u1'),
    ).resolves.toBe('forbidden')
    await expect(
      db
        .selectFrom('artifact_containers')
        .select('archived_at')
        .where('id', '=', 'project-a')
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ archived_at: null })
  })

  test('allows a workspace admin on a team workspace', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'team' })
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
  })

  test('allows a manager when managerRoleEnabled is true', async () => {
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })
    await seedUser(db, {
      id: 'u-manager',
      email: 'Manager@Example.com',
    })

    await expect(
      canEditProjectContainer(
        db,
        'ws-a',
        'project-a',
        { id: 'u-manager', email: 'Manager@Example.com', emailVerified: true },
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe(true)
  })

  test('allows a manager whose stored email is mixed-case', async () => {
    await seedShareDefault(db, {
      email: 'Manager@Example.com',
      role: 'manager',
    })

    await expect(
      canEditProjectContainer(
        db,
        'ws-a',
        'project-a',
        { id: 'u-manager', email: 'manager@example.com', emailVerified: true },
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe(true)
  })

  // 述語は user の所属に依存せず email 一致で manager 行を引く。プロジェクトの
  // ワークスペースに属さない (= 別ワークスペースの社外) manager も、その
  // workspaceId で呼べば通る。cross-workspace の到達 (SharedProjectDetail の
  // 管理入口・プロジェクトワークスペース解決) の配線は後続 PR。
  test('allows a manager who is not a member of the project workspace', async () => {
    await seedShareDefault(db, {
      email: 'external.manager@partner.com',
      role: 'manager',
    })

    await expect(
      canEditProjectContainer(
        db,
        'ws-a',
        'project-a',
        {
          id: 'u-outside-ws-a',
          email: 'External.Manager@partner.com',
          emailVerified: true,
        },
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe(true)
  })

  test('denies a manager when managerRoleEnabled is false or omitted', async () => {
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })
    await seedUser(db, {
      id: 'u-manager',
      email: 'manager@example.com',
    })
    const user = {
      id: 'u-manager',
      email: 'manager@example.com',
      emailVerified: true,
    }

    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', user),
    ).resolves.toBe(false)
    await expect(
      canEditProjectContainer(db, 'ws-a', 'project-a', user, {
        managerRoleEnabled: false,
      }),
    ).resolves.toBe(false)
  })

  test('denies contributor and viewer share defaults even when managerRoleEnabled is true', async () => {
    await seedShareDefault(db, {
      email: 'contributor@example.com',
      role: 'contributor',
    })
    await seedShareDefault(db, {
      email: 'viewer@example.com',
      role: 'viewer',
    })

    await expect(
      canEditProjectContainer(
        db,
        'ws-a',
        'project-a',
        {
          id: 'u-contrib',
          email: 'contributor@example.com',
          emailVerified: true,
        },
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe(false)
    await expect(
      canEditProjectContainer(
        db,
        'ws-a',
        'project-a',
        { id: 'u-viewer', email: 'viewer@example.com', emailVerified: true },
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe(false)
  })

  test('denies users who are not creator, admin, or manager', async () => {
    await seedUser(db, {
      id: 'u2',
      email: 'stranger@example.com',
    })

    await expect(
      canEditProjectContainer(
        db,
        'ws-a',
        'project-a',
        { id: 'u2', email: 'stranger@example.com', emailVerified: true },
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe(false)
  })
})

describe('project roles without external posting', () => {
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

  test.each([
    { plan: 'free', external_posting_enabled: 0 },
    { plan: 'plus', external_posting_enabled: 0 },
    { plan: 'team', external_posting_enabled: 0 },
  ] as const)(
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

describe('resolveUploadContainer cross-workspace', () => {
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
      isExternalPosting: false,
    })
  })

  test('resolves inbox when containerId is null', async () => {
    const result = await resolveUploadContainer(db, poster, null, now)
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.containerKind).toBe('inbox')
    expect(result.workspaceId).toBe('ws-a')
    expect(result.isExternalPosting).toBe(false)
  })

  test('resolves cross-workspace project for contributor when policy allows it', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', 'ws-b')
      .execute()
    await seedShareDefaultForProject(db, {
      projectContainerId: 'project-b',
      email: 'owner@example.com',
      role: 'contributor',
    })

    const result = await resolveUploadContainer(db, poster, 'project-b', now)
    expect(result).toEqual({
      kind: 'ok',
      containerId: 'project-b',
      containerKind: 'project',
      workspaceId: 'ws-b',
      isExternalPosting: true,
    })
  })

  test('resolves cross-workspace project for manager when policy allows it', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', 'ws-b')
      .execute()
    await seedShareDefaultForProject(db, {
      projectContainerId: 'project-b',
      email: 'owner@example.com',
      role: 'manager',
    })

    const result = await resolveUploadContainer(db, poster, 'project-b', now)
    expect(result).toEqual({
      kind: 'ok',
      containerId: 'project-b',
      containerKind: 'project',
      workspaceId: 'ws-b',
      isExternalPosting: true,
    })
  })

  test('rejects cross-workspace project when workspace policy disables it', async () => {
    await seedShareDefaultForProject(db, {
      projectContainerId: 'project-b',
      email: 'owner@example.com',
      role: 'contributor',
    })

    const result = await resolveUploadContainer(db, poster, 'project-b', now)
    expect(result).toEqual({ kind: 'invalid-container' })
  })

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

  test('rejects cross-workspace project when destination plan is free', async () => {
    await seedShareDefaultForProject(db, {
      projectContainerId: 'project-b',
      email: 'owner@example.com',
      role: 'contributor',
    })

    const result = await resolveUploadContainer(db, poster, 'project-b', now)
    expect(result).toEqual({ kind: 'invalid-container' })
  })

  test('resolves cross-workspace project when destination plan is plus', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', 'ws-b')
      .execute()
    await seedShareDefaultForProject(db, {
      projectContainerId: 'project-b',
      email: 'owner@example.com',
      role: 'contributor',
    })

    const result = await resolveUploadContainer(db, poster, 'project-b', now)
    expect(result).toEqual({
      kind: 'ok',
      containerId: 'project-b',
      containerKind: 'project',
      workspaceId: 'ws-b',
      isExternalPosting: true,
    })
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
      unarchiveProjectContainer(db, 'ws-a', 'project-0', 'u1'),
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
      unarchiveProjectContainer(db, 'ws-a', 'project-0', 'u1'),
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
      unarchiveProjectContainer(db, 'ws-a', 'project-0', 'u1'),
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
      .set({ plan: 'plus', external_posting_enabled: 1 })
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

  test.each(['creator', 'owner', 'admin'] as const)(
    'refuses all defaults when non-viewer policy is disabled before a %s batch',
    async (actorRole) => {
      await db
        .updateTable('workspaces')
        .set({ plan: 'team', external_posting_enabled: 1 })
        .where('id', '=', 'ws-a')
        .execute()
      const actor = {
        id: actorRole === 'creator' ? 'u1' : 'policy-admin',
        email:
          actorRole === 'creator' ? 'owner@example.com' : 'admin@example.com',
        emailVerified: true,
      }
      if (actorRole !== 'creator') {
        await seedUser(db, actor)
        await db
          .insertInto('workspace_members')
          .values({
            workspace_id: 'ws-a',
            user_id: actor.id,
            role: actorRole,
            status: 'active',
            created_at: '2026-09-17T00:00:00.000Z',
            updated_at: '2026-09-17T00:00:00.000Z',
          })
          .execute()
      }
      await seedShareDefault(db, {
        email: 'target@example.com',
        role: 'viewer',
      })
      await seedShareDefault(db, {
        email: 'remove@example.com',
        role: 'viewer',
      })
      const before = await db
        .selectFrom('project_share_defaults')
        .selectAll()
        .orderBy('id')
        .execute()
      sqliteRef.beforeNextBatch = async () => {
        await db
          .updateTable('workspaces')
          .set({ external_posting_enabled: 0 })
          .where('id', '=', 'ws-a')
          .execute()
      }
      await expect(
        saveProjectShareDefaultsService(
          db,
          'ws-a',
          'project-a',
          actor,
          {
            addEmails: ['human@example.com'],
            addEntries:
              actorRole === 'creator'
                ? [{ email: 'new@example.com', role: 'contributor' }]
                : [],
            removeEmails: ['remove@example.com'],
            roleChanges: [
              {
                email: 'target@example.com',
                role: actorRole === 'creator' ? 'viewer' : 'manager',
              },
            ],
          },
          'owner@example.com',
          { allowNonViewerRoles: true },
        ),
      ).resolves.toBe('role-not-allowed')
      await expect(
        db
          .selectFrom('project_share_defaults')
          .selectAll()
          .orderBy('id')
          .execute(),
      ).resolves.toEqual(before)
    },
  )

  test('rejects a non-viewer addition after a plan downgrade before the batch', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('workspaces')
        .set({ plan: 'free' })
        .where('id', '=', 'ws-a')
        .execute()
    }
    await expect(
      saveProjectShareDefaults(
        db,
        'ws-a',
        'project-a',
        'u1',
        {
          addEntries: [{ email: 'new@example.com', role: 'manager' }],
        },
        undefined,
        { allowNonViewerRoles: true },
      ),
    ).resolves.toBe('role-not-allowed')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('keeps viewer mutations and normalized non-viewer no-ops independent of policy', async () => {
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
        { allowNonViewerRoles: true },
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
      { email: 'viewer@example.com', role: 'viewer' },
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
        .set({ plan: 'plus', external_posting_enabled: 1 })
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
            { managerRoleEnabled: true },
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
      .set({ plan: 'plus', external_posting_enabled: 1 })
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
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe('forbidden')
    await expect(
      db.selectFrom('project_share_defaults').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('refuses a manager save when external posting is disabled before the batch', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    await seedUser(db, { id: 'manager-atomic', email: 'manager@example.com' })
    await seedShareDefault(db, {
      email: 'manager@example.com',
      role: 'manager',
    })
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('workspaces')
        .set({ external_posting_enabled: 0 })
        .where('id', '=', 'ws-a')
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
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe('forbidden')
    await expect(
      db
        .selectFrom('project_share_defaults')
        .select(['email', 'role'])
        .execute(),
    ).resolves.toEqual([{ email: 'manager@example.com', role: 'manager' }])
  })

  test('allows a revoked creator through an independently current manager grant', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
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
        { managerRoleEnabled: true },
      ),
    ).resolves.toBe('ok')
    await expect(
      db
        .selectFrom('project_share_defaults')
        .select(['email', 'role'])
        .orderBy('email')
        .execute(),
    ).resolves.toEqual([
      { email: 'human@example.com', role: 'viewer' },
      { email: 'owner@example.com', role: 'manager' },
    ])
  })

  test('applies other writes before a manager removes their own authority', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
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
        { managerRoleEnabled: true },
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

async function seedUser(db: Kysely<DB>, input: { id: string; email: string }) {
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
      workspace_id: 'ws-a',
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
    ['free owner', 'free', 'owner', null, true, false, false, false],
    ['plus admin', 'plus', 'admin', null, true, false, false, false],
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
