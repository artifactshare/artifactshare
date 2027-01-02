import { createD1TestServer, d1TestWorker } from '../test/d1-test-server'
import { WRITTEN_ACTIVITY_SQL } from '~/test/activity-fixtures'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const bucketObjects = vi.hoisted(() => new Set<string>())
const bucketDelete = vi.hoisted(() =>
  vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys])
      bucketObjects.delete(key)
  }),
)

vi.mock('cloudflare:workers', () => ({
  env: {
    BUCKET: {
      delete: bucketDelete,
      put: async (key: string) => {
        bucketObjects.add(key)
      },
      list: async ({ prefix }: { prefix: string }) => ({
        objects: [...bucketObjects]
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({ key })),
        truncated: false,
      }),
    },
    ['BETTER_AUTH_' + 'SECRET']: 'd1-test-secret-with-enough-entropy',
  },
}))

import { removeWorkspaceMember } from '~/modules/membership'
import {
  CLI_DEVICE_SESSION_USER_AGENT,
  issueCliRefreshCredential,
} from '~/services/cli/cli-refresh-credentials.server'
import {
  createApiToken,
  createApiTokenOnce,
  findUserByApiToken,
} from '../services/api-tokens.server'
import { commitDialogChanges } from '~/modules/sharing'
import { createDb } from '../services/db.server'
import { applyD1MigrationsWithBaselineColumns } from '../test/d1-baseline-columns'
import {
  createProjectContainer,
  saveProjectShareDefaults,
  editShareableSettings,
  deleteShareable,
  moveShareableContainer,
} from '~/modules/organize'
import {
  beginStaticSiteBundleUploadSession,
  beginStaticSiteBundleVersionUploadSession,
} from '../services/static-site/static-site-upload-session.server'
import { uploadShareable, createVersion } from '../modules/publish'
import type { CliAuthority } from '~/lib/cli-authority-policy'

const server = createD1TestServer()
const worker = d1TestWorker(server)
let database: D1Database

const at = '2026-09-17T00:00:00.000Z'

beforeAll(async () => {
  await server.listen()
  database = await applyD1MigrationsWithBaselineColumns(worker)
})

afterAll(async () => {
  await server.close()
})

function beforeFirstBatch(
  source: D1Database,
  action: () => Promise<unknown>,
): D1Database {
  let pending = true
  return new Proxy(source, {
    get(target, property) {
      if (property === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (pending) {
            pending = false
            await action()
          }
          return await target.batch(statements)
        }
      }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

function failStatement(source: D1Database, pattern: RegExp): D1Database {
  return new Proxy(source, {
    get(target, property) {
      if (property === 'prepare') {
        return (query: string) =>
          pattern.test(query)
            ? target.prepare('INSERT INTO table_that_does_not_exist VALUES (1)')
            : target.prepare(query)
      }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

async function seedProject(prefix: string) {
  await database.batch([
    database
      .prepare(
        `INSERT INTO workspaces (
          id, name, plan, created_at
        ) VALUES (?, ?, 'team', ?)`,
      )
      .bind(`${prefix}-ws`, prefix, at),
    database
      .prepare(
        `INSERT INTO users (
          id, email, email_verified, name, created_at, updated_at,
          workspace_id, google_sub, kind
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, 'human')`,
      )
      .bind(
        `${prefix}-owner`,
        `${prefix}@example.com`,
        prefix,
        at,
        at,
        `${prefix}-ws`,
        `${prefix}-sub`,
      ),
    database
      .prepare(
        `INSERT INTO artifact_containers (
          id, workspace_id, kind, created_by_id, name, created_at, updated_at
        ) VALUES (?, ?, 'project', ?, ?, ?, ?)`,
      )
      .bind(
        `${prefix}-project`,
        `${prefix}-ws`,
        `${prefix}-owner`,
        prefix,
        at,
        at,
      ),
  ])
}

async function seedDeletion(prefix: string) {
  await seedProject(prefix)
  await database.batch([
    database
      .prepare(
        `INSERT INTO shareables (
          id, workspace_id, owner_user_id, name, artifact_kind, visibility,
          created_at, updated_at, container_id
        ) VALUES (?, ?, ?, ?, 'html_page', 'private', ?, ?, ?)`,
      )
      .bind(
        `${prefix}-share`,
        `${prefix}-ws`,
        `${prefix}-owner`,
        `${prefix}.html`,
        at,
        at,
        `${prefix}-project`,
      ),
    database
      .prepare(
        `INSERT INTO versions (
          id, shareable_id, artifact_kind, status, r2_key, size_bytes,
          sha256, created_by_id, created_at, entrypoint_path
        ) VALUES (?, ?, 'html_page', 'published', ?, 100, ?, ?, ?, '/index.html')`,
      )
      .bind(
        `${prefix}-version`,
        `${prefix}-share`,
        `${prefix}/index.html`,
        `${prefix}-sha`,
        `${prefix}-owner`,
        at,
      ),
    database
      .prepare(
        `UPDATE workspaces
         SET storage_used_bytes = 100, storage_updated_at = ?
         WHERE id = ?`,
      )
      .bind(at, `${prefix}-ws`),
  ])
}

describe(
  'atomic authorization mutation D1 batches',
  { concurrent: false },
  () => {
    it('executes a guarded project save and classifies creator revocation', async () => {
      const prefix = 'atomic-project-auth'
      await seedProject(prefix)
      const actor = {
        id: `${prefix}-owner`,
        email: `${prefix}@example.com`,
        emailVerified: true,
      }
      const db = createDb(database)
      await expect(
        saveProjectShareDefaults(
          db,
          `${prefix}-ws`,
          `${prefix}-project`,
          actor,
          { addEmails: ['first@example.com'] },
          actor.email,
        ),
      ).resolves.toBe('ok')

      const raced = createDb(
        beforeFirstBatch(database, () =>
          database
            .prepare(
              `INSERT INTO workspace_members (
              workspace_id, user_id, role, status, created_at, updated_at
            ) VALUES (?, ?, 'member', 'removed', ?, ?)`,
            )
            .bind(`${prefix}-ws`, actor.id, at, at)
            .run(),
        ),
      )
      await expect(
        saveProjectShareDefaults(
          raced,
          `${prefix}-ws`,
          `${prefix}-project`,
          actor,
          { addEmails: ['second@example.com'] },
          actor.email,
        ),
      ).resolves.toBe('forbidden')
      const rows = await database
        .prepare(
          'SELECT email FROM project_share_defaults WHERE project_container_id = ? ORDER BY email',
        )
        .bind(`${prefix}-project`)
        .all<{ email: string }>()
      expect(rows.results).toEqual([{ email: 'first@example.com' }])
    })

    it('suppresses debit, audit, delete, and R2 cleanup after owner revocation', async () => {
      const prefix = 'atomic-delete-auth'
      await seedDeletion(prefix)
      bucketDelete.mockClear()
      const user = {
        id: `${prefix}-owner`,
        email: `${prefix}@example.com`,
        emailVerified: true,
        workspaceId: `${prefix}-ws`,
      }
      const raced = createDb(
        beforeFirstBatch(database, () =>
          database
            .prepare(
              `INSERT INTO workspace_members (
              workspace_id, user_id, role, status, created_at, updated_at
            ) VALUES (?, ?, 'member', 'removed', ?, ?)`,
            )
            .bind(user.workspaceId, user.id, at, at)
            .run(),
        ),
      )

      await expect(
        deleteShareable(raced, user, `${prefix}-share`),
      ).resolves.toEqual({ kind: 'not-found' })
      const [shareable, workspace, audit] = await Promise.all([
        database
          .prepare('SELECT id FROM shareables WHERE id = ?')
          .bind(`${prefix}-share`)
          .first(),
        database
          .prepare(
            'SELECT storage_used_bytes, storage_updated_at FROM workspaces WHERE id = ?',
          )
          .bind(user.workspaceId)
          .first<{ storage_used_bytes: number; storage_updated_at: string }>(),
        database
          .prepare(
            'SELECT COUNT(*) AS count FROM activities WHERE subject_id = ? AND subject_type IS NOT NULL',
          )
          .bind(`${prefix}-share`)
          .first<{ count: number }>(),
      ])
      expect(shareable).toEqual({ id: `${prefix}-share` })
      expect(workspace).toEqual({
        storage_used_bytes: 100,
        storage_updated_at: at,
      })
      expect(Number(audit?.count)).toBe(0)
      expect(bucketDelete).not.toHaveBeenCalled()
    })

    it('accepts the production D1 delete receipt before R2 cleanup', async () => {
      const prefix = 'atomic-delete-receipt'
      await seedDeletion(prefix)
      bucketDelete.mockClear()
      const user = {
        id: `${prefix}-owner`,
        email: `${prefix}@example.com`,
        emailVerified: true,
        workspaceId: `${prefix}-ws`,
      }

      await expect(
        deleteShareable(createDb(database), user, `${prefix}-share`),
      ).resolves.toEqual({ kind: 'ok' })
      const [shareable, workspace, audit] = await Promise.all([
        database
          .prepare('SELECT id FROM shareables WHERE id = ?')
          .bind(`${prefix}-share`)
          .first(),
        database
          .prepare('SELECT storage_used_bytes FROM workspaces WHERE id = ?')
          .bind(user.workspaceId)
          .first<{ storage_used_bytes: number }>(),
        database
          .prepare(
            'SELECT COUNT(*) AS count FROM activities WHERE subject_id = ? AND subject_type IS NOT NULL',
          )
          .bind(`${prefix}-share`)
          .first<{ count: number }>(),
      ])
      expect(shareable).toBeNull()
      expect(workspace?.storage_used_bytes).toBe(0)
      expect(Number(audit?.count)).toBe(1)
      expect(bucketDelete).toHaveBeenCalledTimes(1)
    })

    it('rolls back earlier deletion writes when DELETE fails', async () => {
      const prefix = 'atomic-delete-rollback'
      await seedDeletion(prefix)
      bucketDelete.mockClear()
      const db = createDb(failStatement(database, /delete from "shareables"/u))
      const user = {
        id: `${prefix}-owner`,
        email: `${prefix}@example.com`,
        emailVerified: true,
        workspaceId: `${prefix}-ws`,
      }

      await expect(
        deleteShareable(db, user, `${prefix}-share`),
      ).resolves.toEqual({
        kind: 'delete-failed',
      })
      const workspace = await database
        .prepare(
          'SELECT storage_used_bytes, storage_updated_at FROM workspaces WHERE id = ?',
        )
        .bind(user.workspaceId)
        .first<{ storage_used_bytes: number; storage_updated_at: string }>()
      expect(workspace).toEqual({
        storage_used_bytes: 100,
        storage_updated_at: at,
      })
      expect(bucketDelete).not.toHaveBeenCalled()
    })
  },
)

const removalFailures = {
  none: null,
  audit: /^insert into "activities"/,
  api: /^update "api_tokens"/,
  access: /^delete from "oauthAccessToken"/,
  refresh: /^delete from "oauthRefreshToken"/,
  version: /^update "users" set "oauth_token_version"/,
  cli: /^update "cli_refresh_credentials"/,
  sessions: /^delete from "sessions"/,
  workspace: /^insert into "workspaces"/,
  owner: /^insert into "workspace_members"/,
  move: /^update "users" set "workspace_id"/,
  membership: /^update "workspace_members" set "status" = /,
}

it.each(Object.entries(removalFailures))(
  'member removal atomically revokes credentials (failure=%s)',
  async (failure, failurePattern) => {
    const prefix = `remove-${failure}`
    const finalFailed = failure !== 'none'
    await seedProject(prefix)
    const ws = `${prefix}-ws`
    const owner = `${prefix}-owner`
    const member = `${prefix}-member`
    await database.batch([
      database
        .prepare(
          'INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, google_sub) VALUES (?, ?, 1, ?, ?, ?, ?, ?)',
        )
        .bind(
          member,
          `${member}@example.com`,
          member,
          at,
          at,
          ws,
          `${member}-sub`,
        ),
      database
        .prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'owner', 'active', ?, ?)",
        )
        .bind(ws, owner, at, at),
      database
        .prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'active', ?, ?)",
        )
        .bind(ws, member, at, at),
      database
        .prepare(
          'INSERT INTO sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(prefix, member, crypto.randomUUID(), '2099-01-01', at, at),
      database
        .prepare(
          'INSERT INTO sessions (id, user_id, token, expires_at, user_agent, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(
          `${prefix}-device`,
          member,
          `${prefix}-device-token`,
          '2099-01-01',
          CLI_DEVICE_SESSION_USER_AGENT,
          at,
          at,
        ),
      database
        .prepare(
          "INSERT INTO oauthClient (id, clientId, public, redirectUris) VALUES (?, ?, 1, '[]')",
        )
        .bind(prefix, prefix),
      database
        .prepare(
          "INSERT INTO oauthRefreshToken (id, token, clientId, userId, scopes) VALUES (?, ?, ?, ?, '[]')",
        )
        .bind(prefix, crypto.randomUUID(), prefix, member),
      database
        .prepare(
          "INSERT INTO oauthAccessToken (id, token, clientId, userId, scopes) VALUES (?, ?, ?, ?, '[]')",
        )
        .bind(prefix, crypto.randomUUID(), prefix, member),
    ])
    const setupDb = createDb(database)
    const api = await createApiToken(setupDb, member, 'existing')
    await issueCliRefreshCredential(setupDb, member, `${prefix}-device-token`)
    await setupDb.destroy()
    const beforeWorkspaces = await database
      .prepare('SELECT count(*) AS n FROM workspaces')
      .first()
    const db = createDb(
      failurePattern ? failStatement(database, failurePattern) : database,
    )
    try {
      const removal = removeWorkspaceMember(
        db,
        { id: owner, workspaceId: ws },
        member,
      )
      if (finalFailed) await expect(removal).rejects.toThrow()
      else expect(await removal).toEqual({ kind: 'ok' })
      expect(Boolean(await findUserByApiToken(db, api.token))).toBe(finalFailed)
      const user = await db
        .selectFrom('users')
        .select(['workspace_id', 'oauth_token_version'])
        .where('id', '=', member)
        .executeTakeFirstOrThrow()
      expect(user.workspace_id === ws).toBe(finalFailed)
      if (finalFailed) {
        expect(
          await database
            .prepare('SELECT count(*) AS n FROM workspaces')
            .first(),
        ).toEqual(beforeWorkspaces)
        expect(
          await db
            .selectFrom('workspace_members')
            .select('workspace_id')
            .where('user_id', '=', member)
            .execute(),
        ).toEqual([{ workspace_id: ws }])
      }
      expect(user.oauth_token_version).toBe(finalFailed ? 0 : 1)
      expect(
        await database
          .prepare('SELECT revoked FROM oauthRefreshToken WHERE id = ?')
          .bind(prefix)
          .first(),
      ).toEqual(finalFailed ? { revoked: null } : null)
      expect(
        Boolean(
          await database
            .prepare('SELECT id FROM oauthAccessToken WHERE id = ?')
            .bind(prefix)
            .first(),
        ),
      ).toBe(finalFailed)
      expect(
        Boolean(
          await db
            .selectFrom('sessions')
            .select('id')
            .where('user_id', '=', member)
            .executeTakeFirst(),
        ),
      ).toBe(finalFailed)
      expect(
        Boolean(
          await db
            .selectFrom('cli_refresh_credentials')
            .select('id')
            .where('user_id', '=', member)
            .where('revoked_at', 'is', null)
            .executeTakeFirst(),
        ),
      ).toBe(finalFailed)
      const audits = await db
        .selectFrom('activities')
        .selectAll()
        .where('workspace_id', '=', ws)
        .where('type', 'in', ['member.remove', 'cli.refresh_credential.revoke'])
        .execute()
      expect(audits.length).toBe(finalFailed ? 0 : 2)
      if (!finalFailed)
        expect(
          JSON.parse(
            audits.find((row) => row.type === 'member.remove')!.payload!,
          ),
        ).toMatchObject({
          revoked_api_token_count: 1,
          revoked_oauth_token_count: 2,
        })
      expect(
        (
          await db
            .selectFrom('workspace_members')
            .select('status')
            .where('workspace_id', '=', ws)
            .where('user_id', '=', member)
            .executeTakeFirstOrThrow()
        ).status,
      ).toBe(finalFailed ? 'active' : 'removed')
      if (finalFailed) {
        const retryDb = createDb(database)
        try {
          expect(
            await removeWorkspaceMember(
              retryDb,
              { id: owner, workspaceId: ws },
              member,
            ),
          ).toEqual({ kind: 'ok' })
          expect(await findUserByApiToken(retryDb, api.token)).toBeNull()
          expect(
            await database
              .prepare('SELECT id FROM oauthRefreshToken WHERE userId = ?')
              .bind(member)
              .first(),
          ).toBeNull()
          expect(
            await retryDb
              .selectFrom('sessions')
              .select('id')
              .where('user_id', '=', member)
              .execute(),
          ).toEqual([])
          expect(
            await retryDb
              .selectFrom('cli_refresh_credentials')
              .select('id')
              .where('user_id', '=', member)
              .where('revoked_at', 'is', null)
              .execute(),
          ).toEqual([])
          expect(
            await retryDb
              .selectFrom('users')
              .select('oauth_token_version')
              .where('id', '=', member)
              .executeTakeFirstOrThrow(),
          ).toEqual({ oauth_token_version: 1 })
          expect(
            await removeWorkspaceMember(
              retryDb,
              { id: owner, workspaceId: ws },
              member,
            ),
          ).toEqual({ kind: 'ok' })
          const removals = await retryDb
            .selectFrom('activities')
            .select('payload')
            .where('workspace_id', '=', ws)
            .where('type', '=', 'member.remove')
            .execute()
          expect(removals).toHaveLength(1)
          expect(JSON.parse(removals[0]!.payload!)).toMatchObject({
            revoked_api_token_count: 1,
            revoked_oauth_token_count: 2,
          })
        } finally {
          await retryDb.destroy()
        }
      }
    } finally {
      await db.destroy()
    }
  },
)

async function placementSnapshot(workspaceId: string) {
  const selects = [
    'SELECT * FROM shareables WHERE workspace_id = ?',
    'SELECT * FROM versions WHERE shareable_id IN (SELECT id FROM shareables WHERE workspace_id = ?)',
    'SELECT * FROM version_files WHERE version_id IN (SELECT id FROM versions WHERE shareable_id IN (SELECT id FROM shareables WHERE workspace_id = ?))',
    'SELECT * FROM shareable_grants WHERE shareable_id IN (SELECT id FROM shareables WHERE workspace_id = ?)',
    'SELECT * FROM project_pins WHERE shareable_id IN (SELECT id FROM shareables WHERE workspace_id = ?)',
    'SELECT * FROM artifact_keys WHERE workspace_id = ?',
    `SELECT * FROM activities WHERE workspace_id = ? AND ${WRITTEN_ACTIVITY_SQL}`,
    'SELECT * FROM slack_notification_outbox WHERE shareable_id IN (SELECT id FROM shareables WHERE workspace_id = ?)',
    'SELECT * FROM link_publication_attempts WHERE workspace_id = ?',
    'SELECT * FROM link_publications WHERE workspace_id = ?',
  ]
  return (
    await database.batch(
      selects.map((query) => database.prepare(query).bind(workspaceId)),
    )
  ).map((result) => result.results)
}

// Each case owns a fresh interceptor. Setup uses the original database so it
// cannot consume the hook intended for the final publication/edit batch.
describe(
  'destination placement at the real D1 commit boundary',
  { concurrent: false },
  () => {
    const changes = [
      'allowed',
      'archive',
      'remove-member',
      'downgrade-grant',
      'remove-grant',
      'unverify',
    ] as const
    const families = [
      'move',
      'mixed-edit',
      'file-create',
      'bundle-create',
      'agent-file-version',
      'agent-bundle-version',
      'keyed-version',
      'keyed-bundle-version',
    ] as const
    it.each([
      ...families.flatMap((family) =>
        changes.map((change) => ({ family, change })),
      ),
      ...(
        ['move', 'mixed-edit', 'file-create', 'bundle-create'] as const
      ).flatMap((family) =>
        (['admin-downgrade', 'plan-downgrade'] as const).map((change) => ({
          family,
          change,
        })),
      ),
    ])(
      '$family / $change preserves atomic placement',
      async ({ family, change }) => {
        const prefix = `place-${family}-${change}`
        await seedProject(prefix)
        const user = {
          id: `${prefix}-owner`,
          workspaceId: `${prefix}-ws`,
          email: `${prefix}@example.com`,
          emailVerified: true,
          hd: 'example.com',
        }
        const projectId = `${prefix}-project`
        await database.batch([
          database
            .prepare(
              "UPDATE artifact_containers SET base_visibility = 'private', created_by_id = NULL WHERE id = ?",
            )
            .bind(projectId),
          database
            .prepare(`INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at)
          VALUES (?, ?, ?, 'contributor', ?, ?, ?)`)
            .bind(`${prefix}-grant`, projectId, user.email, user.id, at, at),
          database
            .prepare(`INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
          VALUES (?, ?, 'member', 'active', ?, ?)`)
            .bind(user.workspaceId, user.id, at, at),
          database
            .prepare(
              `INSERT INTO agent_profiles (id, user_id, workspace_id, created_at) VALUES (?, ?, ?, ?)`,
            )
            .bind(`${prefix}-profile`, user.id, user.workspaceId, at),
        ])
        if (change === 'admin-downgrade' || change === 'plan-downgrade') {
          await database.batch([
            database
              .prepare(
                'DELETE FROM project_share_defaults WHERE project_container_id = ?',
              )
              .bind(projectId),
            database
              .prepare(
                "UPDATE workspace_members SET role = 'admin' WHERE workspace_id = ? AND user_id = ?",
              )
              .bind(user.workspaceId, user.id),
          ])
        }
        const db = createDb(database)
        const file = () =>
          new File(['<p>placement</p>'], 'index.html', { type: 'text/html' })
        const authority: CliAuthority = {
          kind: 'agent',
          familyId: `${prefix}-family`,
          workspaceId: user.workspaceId,
          projectId,
          projectNameSnapshot: prefix,
          agentProfileId: `${prefix}-profile`,
        }
        await database.batch([
          database
            .prepare(
              "INSERT INTO cli_family_authorities (family_id,user_id,preset,workspace_id,project_id,project_name_snapshot,agent_profile_id,status,created_at,updated_at) VALUES (?,?,'agent',?,?,?,?,'active',?,?)",
            )
            .bind(
              authority.familyId,
              user.id,
              user.workspaceId,
              projectId,
              prefix,
              authority.agentProfileId,
              at,
              at,
            ),
          database
            .prepare(
              "INSERT INTO cli_refresh_credentials (id,user_id,token_hash,family_id,expires_at,created_at) VALUES (?,?,?,?, '2099-01-01',?)",
            )
            .bind(
              authority.familyId,
              user.id,
              authority.familyId,
              authority.familyId,
              at,
            ),
        ])
        let artifactId = ''
        let versionId = ''
        let keyId: string | undefined
        if (
          family === 'agent-bundle-version' ||
          family === 'keyed-bundle-version'
        ) {
          const started = await beginStaticSiteBundleUploadSession(
            db,
            user,
            projectId,
            family === 'keyed-bundle-version' ? 'stable' : null,
            { createdVia: 'web' },
          )
          if (started.kind !== 'ok') throw new Error(`setup: ${started.kind}`)
          expect((await started.session.addFile(file())).kind).toBe('ok')
          const created = await started.session.commit('project')
          if (created.kind !== 'ok') throw new Error(`setup: ${created.kind}`)
          artifactId = created.id
          versionId = created.versionId
        } else if (
          [
            'move',
            'mixed-edit',
            'agent-file-version',
            'keyed-version',
          ].includes(family)
        ) {
          const created = await uploadShareable(db, user, {
            createdVia: 'web',
            file: file(),
            visibility: 'project',
            grantEmails: [],
            containerId: projectId,
            stableKey: family === 'keyed-version' ? 'stable' : null,
          })
          if (created.kind !== 'ok') throw new Error(`setup: ${created.kind}`)
          artifactId = created.id
          versionId = created.versionId
          if (family === 'keyed-version')
            keyId = (
              await db
                .selectFrom('artifact_keys')
                .select('id')
                .where('shareable_id', '=', artifactId)
                .executeTakeFirstOrThrow()
            ).id
          if (family === 'move' || family === 'mixed-edit') {
            const home = await moveShareableContainer(db, user, artifactId, {
              type: 'inbox',
            })
            expect(home.kind).toBe('ok')
          }
        }
        if (family === 'keyed-bundle-version')
          keyId = (
            await db
              .selectFrom('artifact_keys')
              .select('id')
              .where('shareable_id', '=', artifactId)
              .executeTakeFirstOrThrow()
          ).id
        const before = await placementSnapshot(user.workspaceId)
        const used = await database
          .prepare('SELECT storage_used_bytes FROM workspaces WHERE id = ?')
          .bind(user.workspaceId)
          .first()
        const deletes = bucketDelete.mock.calls.length
        let hookCalled = false
        const guardedDb = createDb(
          beforeFirstBatch(database, async () => {
            hookCalled = true
            if (change === 'archive')
              await database
                .prepare(
                  'UPDATE artifact_containers SET archived_at = ? WHERE id = ?',
                )
                .bind(at, projectId)
                .run()
            if (change === 'remove-member')
              await database
                .prepare(
                  "UPDATE workspace_members SET status = 'removed' WHERE workspace_id = ? AND user_id = ?",
                )
                .bind(user.workspaceId, user.id)
                .run()
            if (change === 'downgrade-grant')
              await database
                .prepare(
                  "UPDATE project_share_defaults SET role = 'viewer' WHERE project_container_id = ?",
                )
                .bind(projectId)
                .run()
            if (change === 'unverify')
              await database
                .prepare('UPDATE users SET email_verified = 0 WHERE id = ?')
                .bind(user.id)
                .run()
            if (change === 'remove-grant')
              await database
                .prepare(
                  'DELETE FROM project_share_defaults WHERE project_container_id = ?',
                )
                .bind(projectId)
                .run()
            if (change === 'admin-downgrade')
              await database
                .prepare(
                  "UPDATE workspace_members SET role = 'member' WHERE workspace_id = ? AND user_id = ?",
                )
                .bind(user.workspaceId, user.id)
                .run()
            if (change === 'plan-downgrade')
              await database
                .prepare("UPDATE workspaces SET plan = 'free' WHERE id = ?")
                .bind(user.workspaceId)
                .run()
          }),
        )
        try {
          let result: { kind: string }
          if (family === 'move')
            result = await moveShareableContainer(guardedDb, user, artifactId, {
              type: 'project',
              projectId,
            })
          else if (family === 'mixed-edit')
            result = await editShareableSettings(guardedDb, user, artifactId, {
              destination: { type: 'project', projectId },
              title: 'Changed title',
              visibility: 'project',
              addEmails: ['viewer@example.com'],
            })
          else if (family === 'file-create')
            result = await uploadShareable(guardedDb, user, {
              createdVia: 'web',
              file: file(),
              visibility: 'project',
              grantEmails: ['viewer@example.com'],
              containerId: projectId,
              stableKey: 'new-key',
            })
          else if (family === 'bundle-create') {
            const started = await beginStaticSiteBundleUploadSession(
              guardedDb,
              user,
              projectId,
              'new-key',
              { createdVia: 'web' },
            )
            if (started.kind !== 'ok') throw new Error(`begin: ${started.kind}`)
            expect((await started.session.addFile(file())).kind).toBe('ok')
            result = await started.session.commit('project', [
              'viewer@example.com',
            ])
          } else if (
            family === 'agent-bundle-version' ||
            family === 'keyed-bundle-version'
          ) {
            const started = await beginStaticSiteBundleVersionUploadSession(
              guardedDb,
              user,
              artifactId,
              family === 'keyed-bundle-version' ? keyId! : null,
              family === 'keyed-bundle-version'
                ? { expectedCurrentVersionId: versionId }
                : { authority, agentProfileId: `${prefix}-profile` },
            )
            if (started.kind !== 'ok') throw new Error(`begin: ${started.kind}`)
            expect((await started.session.addFile(file())).kind).toBe('ok')
            result = await started.session.commitVersion()
          } else
            result = await createVersion({
              db: guardedDb,
              user,
              shareableId: artifactId,
              file: file(),
              ...(family === 'keyed-version'
                ? {
                    expectedCurrentVersionId: versionId,
                    touchArtifactKeyId: keyId,
                  }
                : { authority, agentProfileId: `${prefix}-profile` }),
            })
          expect(hookCalled).toBe(true)
          if (change === 'allowed' || change === 'plan-downgrade')
            expect(result.kind).toBe('ok')
          else {
            expect(result.kind).toBe(
              family.endsWith('create')
                ? 'invalid-container'
                : ['move', 'mixed-edit'].includes(family) &&
                    change === 'remove-member'
                  ? 'not-found'
                  : ['move', 'mixed-edit'].includes(family)
                    ? 'invalid-destination'
                    : 'not-found',
            )
            expect(await placementSnapshot(user.workspaceId)).toEqual(before)
            expect(
              await database
                .prepare(
                  'SELECT storage_used_bytes FROM workspaces WHERE id = ?',
                )
                .bind(user.workspaceId)
                .first(),
            ).toEqual(used)
            const reservations = await database
              .prepare(
                'SELECT COUNT(*) AS total FROM contributor_slot_reservations WHERE workspace_id = ? AND user_id = ?',
              )
              .bind(user.workspaceId, user.id)
              .first<{ total: number }>()
            expect(reservations?.total).toBe(0)
            if (!['move', 'mixed-edit'].includes(family))
              expect(bucketDelete.mock.calls.length).toBeGreaterThan(deletes)
          }
        } finally {
          await guardedDb.destroy()
          await db.destroy()
        }
      },
    )
    it.each([false, true])(
      'link edit to home checks membership at D1 commit: removed=%s',
      async (removed) => {
        const prefix = `home-link-${removed}`
        await seedProject(prefix)
        const user = {
          id: `${prefix}-owner`,
          workspaceId: `${prefix}-ws`,
          email: `${prefix}@example.com`,
          emailVerified: true,
          hd: 'example.com',
        }
        await database
          .prepare(
            'UPDATE workspaces SET link_sharing_enabled = 1 WHERE id = ?',
          )
          .bind(user.workspaceId)
          .run()
        await database
          .prepare(
            "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'active', ?, ?)",
          )
          .bind(user.workspaceId, user.id, at, at)
          .run()
        const db = createDb(database)
        const created = await uploadShareable(db, user, {
          createdVia: 'web',
          file: new File(['<p>home</p>'], 'index.html', { type: 'text/html' }),
          visibility: 'project',
          grantEmails: [],
          containerId: `${prefix}-project`,
        })
        if (created.kind !== 'ok') throw new Error(`setup: ${created.kind}`)
        const before = await placementSnapshot(user.workspaceId)
        let intercepted = false
        const guardedDb = createDb(
          beforeFirstBatch(database, async () => {
            intercepted = true
            if (removed)
              await database
                .prepare(
                  "UPDATE workspace_members SET status = 'removed' WHERE workspace_id = ? AND user_id = ?",
                )
                .bind(user.workspaceId, user.id)
                .run()
          }),
        )
        try {
          const result = await editShareableSettings(
            guardedDb,
            user,
            created.id,
            { destination: { type: 'inbox' }, visibility: 'link' },
          )
          expect(intercepted).toBe(true)
          expect(result.kind).toBe(removed ? 'invalid-destination' : 'ok')
          if (removed)
            expect(await placementSnapshot(user.workspaceId)).toEqual(before)
          else {
            expect(
              await db
                .selectFrom('shareables')
                .innerJoin(
                  'artifact_containers',
                  'artifact_containers.id',
                  'shareables.container_id',
                )
                .select(['shareables.visibility', 'artifact_containers.kind'])
                .where('shareables.id', '=', created.id)
                .executeTakeFirstOrThrow(),
            ).toEqual({ visibility: 'link', kind: 'inbox' })
            expect(
              await db
                .selectFrom('link_publications')
                .select('shareable_id')
                .where('shareable_id', '=', created.id)
                .execute(),
            ).toHaveLength(1)
          }
        } finally {
          await guardedDb.destroy()
          await db.destroy()
        }
      },
    )

    it.each(['file', 'bundle'] as const)(
      'a contributor from another workspace cannot create a %s in the project',
      async (kind) => {
        const prefix = `place-external-${kind}`
        await seedProject(prefix)
        const sourceWorkspace = `${prefix}-source`
        const projectId = `${prefix}-project`
        const user = {
          id: `${prefix}-owner`,
          workspaceId: sourceWorkspace,
          email: `${prefix}@example.com`,
          emailVerified: true,
          hd: 'example.com',
        }
        await database.batch([
          database
            .prepare(
              "INSERT INTO workspaces (id, name, plan, created_at) VALUES (?, ?, 'plus', ?)",
            )
            .bind(sourceWorkspace, prefix, at),
          database
            .prepare('UPDATE users SET workspace_id = ? WHERE id = ?')
            .bind(sourceWorkspace, user.id),
          database
            .prepare(`INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at)
        VALUES (?, ?, ?, 'contributor', ?, ?, ?)`)
            .bind(`${prefix}-grant`, projectId, user.email, user.id, at, at),
        ])
        const before = await placementSnapshot(`${prefix}-ws`)
        const objects = [...bucketObjects].sort()
        const db = createDb(database)
        try {
          const file = new File(['<p>external</p>'], 'index.html', {
            type: 'text/html',
          })
          let result: { kind: string }
          if (kind === 'file')
            result = await uploadShareable(db, user, {
              createdVia: 'web',
              file: file,
              visibility: 'private',
              grantEmails: [],
              containerId: projectId,
            })
          else
            result = await beginStaticSiteBundleUploadSession(
              db,
              user,
              projectId,
              null,
              { createdVia: 'web' },
            )
          expect(result.kind).toBe('invalid-container')
          expect(await placementSnapshot(`${prefix}-ws`)).toEqual(before)
          expect([...bucketObjects].sort()).toEqual(objects)
        } finally {
          await db.destroy()
        }
      },
    )
  },
)

describe('moving a private file into a members-only project on D1', () => {
  async function seedMove(prefix: string) {
    await seedProject(prefix)
    await database.batch([
      database
        .prepare(
          `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
          VALUES (?, ?, 'member', 'active', ?, ?)`,
        )
        .bind(`${prefix}-ws`, `${prefix}-owner`, at, at),
      database
        .prepare(
          `INSERT INTO artifact_containers (
            id, workspace_id, kind, created_by_id, name, base_visibility, created_at, updated_at
          ) VALUES (?, ?, 'project', ?, 'Members only', 'private', ?, ?)`,
        )
        .bind(`${prefix}-dest`, `${prefix}-ws`, `${prefix}-owner`, at, at),
      database
        .prepare(
          `INSERT INTO shareables (
            id, workspace_id, owner_user_id, name, artifact_kind, visibility,
            created_at, updated_at, container_id
          ) VALUES (?, ?, ?, 'move.html', 'html_page', 'private', ?, ?, ?)`,
        )
        .bind(
          `${prefix}-share`,
          `${prefix}-ws`,
          `${prefix}-owner`,
          at,
          at,
          `${prefix}-project`,
        ),
    ])
    return { id: `${prefix}-owner`, workspaceId: `${prefix}-ws` }
  }

  const stored = (prefix: string) =>
    database
      .prepare(
        `SELECT s.container_id, s.visibility,
          (SELECT COUNT(*) FROM activities a
            WHERE a.shareable_id = s.id AND a.type = 'visibility_changed') AS events
        FROM shareables s WHERE s.id = ?`,
      )
      .bind(`${prefix}-share`)
      .first()

  it('adopts the project audience in the move batch', async () => {
    const prefix = 'move-adopt'
    const user = await seedMove(prefix)
    const db = createDb(database)
    try {
      expect(
        await moveShareableContainer(db, user, `${prefix}-share`, {
          type: 'project',
          projectId: `${prefix}-dest`,
        }),
      ).toMatchObject({
        visibility: 'project',
        audience: { kind: 'adopted-project', from: 'private' },
      })
      expect(await stored(prefix)).toEqual({
        container_id: `${prefix}-dest`,
        visibility: 'project',
        events: 1,
      })
    } finally {
      await db.destroy()
    }
  })

  it.each([
    [
      'the project opens to everyone',
      'workspace-project',
      "UPDATE artifact_containers SET base_visibility = 'workspace' WHERE id = ?",
    ],
    [
      'an outside member joins',
      'external-members',
      `INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at)
        SELECT 'outside', ?, 'guest@partner.example', 'viewer', created_by_id, created_at, updated_at
        FROM artifact_containers LIMIT 1`,
    ],
  ])(
    'keeps it private when %s before the batch',
    async (_name, reason, change) => {
      const prefix = `move-race-${reason}`
      const user = await seedMove(prefix)
      if (reason === 'external-members')
        await database
          .prepare("UPDATE workspaces SET hd = 'example.com' WHERE id = ?")
          .bind(`${prefix}-ws`)
          .run()
      const db = createDb(
        beforeFirstBatch(database, () =>
          database.prepare(change).bind(`${prefix}-dest`).run(),
        ),
      )
      try {
        expect(
          await moveShareableContainer(db, user, `${prefix}-share`, {
            type: 'project',
            projectId: `${prefix}-dest`,
          }),
        ).toMatchObject({
          visibility: 'private',
          audience: { kind: 'kept-private', reason },
        })
        expect(await stored(prefix)).toEqual({
          container_id: `${prefix}-dest`,
          visibility: 'private',
          events: 0,
        })
      } finally {
        await db.destroy()
      }
    },
  )
})

describe('changing who can view a colleague’s project file on D1', () => {
  async function seedColleague(
    prefix: string,
    role: 'contributor' | 'manager',
  ) {
    await seedProject(prefix)
    const mover = {
      id: `${prefix}-mover`,
      workspaceId: `${prefix}-ws`,
      email: `${prefix}-mover@example.com`,
      emailVerified: true,
    }
    await database.batch([
      database
        .prepare(
          `INSERT INTO users (id, google_sub, email, name, workspace_id, email_verified, created_at, updated_at)
          VALUES (?, ?, ?, 'Mover', ?, 1, ?, ?)`,
        )
        .bind(mover.id, mover.id, mover.email, mover.workspaceId, at, at),
      database
        .prepare(
          `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
          VALUES (?, ?, 'member', 'active', ?, ?)`,
        )
        .bind(mover.workspaceId, mover.id, at, at),
      database
        .prepare(
          "UPDATE artifact_containers SET base_visibility = 'private' WHERE id = ?",
        )
        .bind(`${prefix}-project`),
      database
        .prepare(
          `INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          `${prefix}-grant`,
          `${prefix}-project`,
          mover.email,
          role,
          `${prefix}-owner`,
          at,
          at,
        ),
      database
        .prepare(
          `INSERT INTO artifact_containers (
            id, workspace_id, kind, created_by_id, name, base_visibility, created_at, updated_at
          ) VALUES (?, ?, 'project', ?, 'Whole company', 'workspace', ?, ?)`,
        )
        .bind(`${prefix}-dest`, mover.workspaceId, `${prefix}-owner`, at, at),
      database
        .prepare(
          `INSERT INTO shareables (
            id, workspace_id, owner_user_id, name, artifact_kind, visibility,
            created_at, updated_at, container_id
          ) VALUES (?, ?, ?, 'move.html', 'html_page', 'project', ?, ?, ?)`,
        )
        .bind(
          `${prefix}-share`,
          mover.workspaceId,
          `${prefix}-owner`,
          at,
          at,
          `${prefix}-project`,
        ),
    ])
    return mover
  }

  it.each([
    ['contributor', false, 'audience-change-not-allowed'],
    ['manager', false, 'ok'],
    ['manager', true, 'audience-change-not-allowed'],
  ] as const)(
    'a %s (made a contributor before the batch: %s) gets %s',
    async (role, downgraded, expected) => {
      const prefix = `move-audience-${role}-${downgraded}`
      const mover = await seedColleague(prefix, role)
      const destination = {
        type: 'project',
        projectId: `${prefix}-dest`,
      } as const
      const db = createDb(
        beforeFirstBatch(database, async () => {
          if (downgraded)
            await database
              .prepare(
                "UPDATE project_share_defaults SET role = 'contributor' WHERE id = ?",
              )
              .bind(`${prefix}-grant`)
              .run()
        }),
      )
      try {
        expect(
          await moveShareableContainer(
            db,
            mover,
            `${prefix}-share`,
            destination,
          ),
        ).toMatchObject({ kind: expected })
        expect(
          await database
            .prepare('SELECT container_id FROM shareables WHERE id = ?')
            .bind(`${prefix}-share`)
            .first('container_id'),
        ).toBe(expected === 'ok' ? `${prefix}-dest` : `${prefix}-project`)
      } finally {
        await db.destroy()
      }
    },
  )

  it.each([
    ['manager', 'project', { visibility: 'workspace' }, false, 'ok'],
    ['manager', 'workspace', { visibility: 'project' }, false, 'ok'],
    ['manager', 'project', { visibility: 'workspace' }, true, 'not-found'],
    ['manager', 'project', { visibility: 'private' }, false, 'not-found'],
    ['manager', 'project', { visibility: 'link' }, false, 'not-found'],
    ['manager', 'private', { visibility: 'project' }, false, 'not-found'],
    ['manager', 'link', { visibility: 'workspace' }, false, 'not-found'],
    [
      'manager',
      'project',
      { visibility: 'workspace', addEmails: ['guest@example.com'] },
      false,
      'not-found',
    ],
    ['contributor', 'project', { visibility: 'workspace' }, false, 'not-found'],
  ] as const)(
    'a %s changing a %s file with %j (made a contributor before the batch: %s) gets %s',
    async (role, from, payload, downgraded, expected) => {
      const prefix = `audience-${role}-${from}-${payload.visibility}-${downgraded}-${'addEmails' in payload}`
      const actor = {
        ...(await seedColleague(prefix, role)),
        hd: 'example.com',
      }
      await database
        .prepare('UPDATE shareables SET visibility = ? WHERE id = ?')
        .bind(from, `${prefix}-share`)
        .run()
      const db = createDb(
        beforeFirstBatch(database, async () => {
          if (downgraded)
            await database
              .prepare(
                "UPDATE project_share_defaults SET role = 'contributor' WHERE id = ?",
              )
              .bind(`${prefix}-grant`)
              .run()
        }),
      )
      try {
        expect(
          await commitDialogChanges(db, actor, `${prefix}-share`, payload),
        ).toMatchObject({ kind: expected })
        expect(
          await database
            .prepare(
              `SELECT visibility,
                (SELECT count(*) FROM activities
                  WHERE shareable_id = shareables.id AND actor_user_id = ?
                    AND type = 'visibility_changed') AS events,
                (SELECT count(*) FROM shareable_grants
                  WHERE shareable_id = shareables.id) AS grants
              FROM shareables WHERE id = ?`,
            )
            .bind(actor.id, `${prefix}-share`)
            .first(),
        ).toEqual({
          visibility: expected === 'ok' ? payload.visibility : from,
          events: expected === 'ok' ? 1 : 0,
          grants: 0,
        })
      } finally {
        await db.destroy()
      }
    },
  )
})

describe('one create per form key on D1', { concurrent: false }, () => {
  const key = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d'

  async function count(sql: string, ...params: string[]) {
    const row = await database
      .prepare(sql)
      .bind(...params)
      .first<{ n: number }>()
    return row?.n
  }

  it('a token request that loses the race to its own key rolls back and answers with the winner', async () => {
    const prefix = 'create-key-token'
    await seedProject(prefix)
    const owner = `${prefix}-owner`
    let winner: Awaited<ReturnType<typeof createApiTokenOnce>> | undefined
    const raced = createDb(
      beforeFirstBatch(database, async () => {
        winner = await createApiTokenOnce(createDb(database), owner, 'CI', key)
      }),
    )

    const loser = await createApiTokenOnce(raced, owner, 'CI', key)

    expect(winner?.kind).toBe('created')
    expect(loser).toEqual({
      kind: 'already-created',
      id: winner?.kind === 'created' ? winner.id : null,
      name: 'CI',
    })
    expect(
      await count(
        'SELECT count(*) AS n FROM api_tokens WHERE user_id = ?',
        owner,
      ),
    ).toBe(1)
    expect(
      await count(
        'SELECT count(*) AS n FROM create_requests WHERE user_id = ?',
        owner,
      ),
    ).toBe(1)
  })

  it('a project request that loses the race to its own key leaves no project or membership behind', async () => {
    const prefix = 'create-key-project'
    await seedProject(prefix)
    const workspace = `${prefix}-ws`
    const owner = `${prefix}-owner`
    const input = {
      name: 'Launch notes',
      description: null,
      baseVisibility: 'workspace' as const,
      idempotencyKey: key,
    }
    let winner: Awaited<ReturnType<typeof createProjectContainer>> | undefined
    const raced = createDb(
      beforeFirstBatch(database, async () => {
        winner = await createProjectContainer(
          createDb(database),
          workspace,
          owner,
          input,
        )
      }),
    )

    const loser = await createProjectContainer(raced, workspace, owner, input)

    expect(winner?.kind).toBe('ok')
    expect(loser).toEqual({
      kind: 'already-created',
      id: winner?.kind === 'ok' ? winner.id : null,
    })
    expect(
      await count(
        "SELECT count(*) AS n FROM artifact_containers WHERE workspace_id = ? AND name = 'Launch notes'",
        workspace,
      ),
    ).toBe(1)
    expect(
      await count(
        `SELECT count(*) AS n FROM project_members
         JOIN artifact_containers ON artifact_containers.id = container_id
         WHERE user_id = ? AND name = 'Launch notes'`,
        owner,
      ),
    ).toBe(1)
  })

  it.each([
    { plan: 'team', idempotencyKey: undefined },
    { plan: 'free', idempotencyKey: '7a2d3c9f-4e5b-4a6c-8d7e-9f0a1b2c3d4e' },
  ])(
    'a project whose creator membership fails leaves no project or key behind ($plan, key: $idempotencyKey)',
    async ({ plan, idempotencyKey }) => {
      const prefix = `create-key-rollback-${plan}`
      await seedProject(prefix)
      const workspace = `${prefix}-ws`
      const owner = `${prefix}-owner`
      await database
        .prepare('UPDATE workspaces SET plan = ? WHERE id = ?')
        .bind(plan, workspace)
        .run()
      const trigger = `fail_membership_${plan}`
      await database
        .prepare(
          `CREATE TRIGGER ${trigger} BEFORE INSERT ON project_members
           WHEN NEW.user_id = '${owner}'
           BEGIN SELECT RAISE(ABORT, 'membership refused'); END`,
        )
        .run()
      try {
        await expect(
          createProjectContainer(createDb(database), workspace, owner, {
            name: 'Rollback notes',
            description: null,
            baseVisibility: 'workspace',
            idempotencyKey,
          }),
        ).rejects.toThrow(/membership refused/u)
      } finally {
        await database.prepare(`DROP TRIGGER ${trigger}`).run()
      }

      expect(
        await count(
          "SELECT count(*) AS n FROM artifact_containers WHERE workspace_id = ? AND name = 'Rollback notes'",
          workspace,
        ),
      ).toBe(0)
      expect(
        await count(
          'SELECT count(*) AS n FROM create_requests WHERE user_id = ?',
          owner,
        ),
      ).toBe(0)
    },
  )
})
