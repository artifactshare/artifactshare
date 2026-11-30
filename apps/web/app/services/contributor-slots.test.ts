import { vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import { sql } from 'kysely'
import { describe, expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import {
  finalizeContributorSlotQueries,
  releaseContributorSlot,
  reserveContributorSlot,
} from './upload-quota.server'

const NOW = '2026-11-30T00:00:00.000Z'

async function seed() {
  const { db } = createMigratedInMemoryDb()
  await sql`INSERT INTO workspaces (id, hd, name, created_at, plan, storage_quota_bytes, storage_used_bytes, storage_updated_at)
    VALUES ('ws1', 'example.com', 'Example', ${NOW}, 'team', 1, 0, ${NOW})`.execute(
    db,
  )
  for (const id of ['done', 'a', 'b'])
    await sql`INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id)
      VALUES (${id}, ${`${id}@example.com`}, 1, ${id}, ${NOW}, ${NOW}, 'ws1')`.execute(
      db,
    )
  await sql`INSERT INTO workspace_members (workspace_id, user_id, role, status, first_contributed_at, last_contributed_at, created_at, updated_at)
    VALUES ('ws1', 'done', 'owner', 'active', ${NOW}, ${NOW}, ${NOW}, ${NOW})`.execute(
    db,
  )
  return db
}

const reserve = (
  db: Awaited<ReturnType<typeof seed>>,
  userId: string,
  now = NOW,
) => reserveContributorSlot(db, { workspaceId: 'ws1', userId, now, limit: 2 })

describe('contributor slot reservations', () => {
  test('a live reservation holds the slot until it is released', async () => {
    const db = await seed()
    const first = await reserve(db, 'a')
    expect(first.kind).toBe('ok')
    expect((await reserve(db, 'b')).kind).toBe('over-limit')

    if (first.kind !== 'ok') throw new Error('expected a reservation')
    await releaseContributorSlot(db, first.slot)
    expect((await reserve(db, 'b')).kind).toBe('ok')
  })

  test('a holder reserves again without taking another slot', async () => {
    const db = await seed()
    expect((await reserve(db, 'a')).kind).toBe('ok')
    expect((await reserve(db, 'a')).kind).toBe('ok')
  })

  test('an expired reservation no longer holds the slot', async () => {
    const db = await seed()
    expect((await reserve(db, 'a')).kind).toBe('ok')
    expect((await reserve(db, 'b', '2026-11-30T02:00:00.000Z')).kind).toBe('ok')
  })

  test('a finalized reservation becomes a contribution and frees the row', async () => {
    const db = await seed()
    const reserved = await reserve(db, 'a')
    if (reserved.kind !== 'ok') throw new Error('expected a reservation')
    for (const query of finalizeContributorSlotQueries(db, reserved.slot, NOW))
      await (query as unknown as { execute: () => Promise<unknown> }).execute()
    const member = await db
      .selectFrom('workspace_members')
      .select('first_contributed_at')
      .where('user_id', '=', 'a')
      .executeTakeFirstOrThrow()
    expect(member.first_contributed_at).toBe(NOW)
    const rows = await db
      .selectFrom('contributor_slot_reservations')
      .select('id')
      .execute()
    expect(rows).toEqual([])
    expect((await reserve(db, 'b')).kind).toBe('over-limit')
  })
})
