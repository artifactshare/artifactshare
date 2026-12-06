import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import { pruneRetainedEventsQuery } from '../events.server'
import { securityAuditInsertQuery } from './security-audit.server'

describe('security audit records', () => {
  let db: Kysely<DB>

  beforeEach(() => {
    const fixture = createMigratedInMemoryDb()
    fixture.sqlite
      .prepare(
        "INSERT INTO workspaces (id, name, plan, created_at) VALUES ('workspace-1', 'workspace-1', 'team', '2026-01-01T00:00:00.000Z')",
      )
      .run()
    db = fixture.db
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('stores only durable MCP attribution values', async () => {
    await (
      securityAuditInsertQuery(db, {
        workspaceId: 'workspace-1',
        actorId: 'user-1',
        clientId: 'oauth-client-1',
        development: false,
        subjectId: 'artifact-1',
        action: 'artifact.publish',
        createdAt: '2026-08-16T00:00:00.000Z',
      }) as unknown as { execute(): Promise<unknown> }
    ).execute()

    expect(
      await db.selectFrom('activities').selectAll().executeTakeFirstOrThrow(),
    ).toMatchObject({
      workspace_id: 'workspace-1',
      actor_user_id: 'user-1',
      client_type: 'oauth_client',
      client_id: 'oauth-client-1',
      subject_type: 'shareable',
      subject_id: 'artifact-1',
      shareable_id: null,
      type: 'artifact.publish',
      created_at: '2026-08-16T00:00:00.000Z',
    })
  })

  test('prunes records older than 400 days and keeps the rest', async () => {
    const values = [
      ['old', '2025-07-12T00:00:00.000Z'],
      ['boundary', '2025-07-13T00:00:00.000Z'],
      ['new', '2025-07-13T00:00:00.001Z'],
    ] as const
    for (const [subjectId, createdAt] of values) {
      await (
        securityAuditInsertQuery(db, {
          workspaceId: 'workspace-1',
          actorId: 'user-1',
          clientId: null,
          development: true,
          subjectId,
          action: 'artifact.update',
          createdAt,
        }) as unknown as { execute(): Promise<unknown> }
      ).execute()
    }

    const result = await pruneRetainedEventsQuery(db, {
      now: new Date('2026-08-17T00:00:00.000Z'),
      limit: 1000,
    }).executeTakeFirst()
    expect(Number(result.numDeletedRows)).toBe(1)
    expect(
      await db.selectFrom('activities').select('subject_id').execute(),
    ).toEqual([{ subject_id: 'boundary' }, { subject_id: 'new' }])
  })
})
