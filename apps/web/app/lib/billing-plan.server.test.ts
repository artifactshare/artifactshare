import { sql } from 'kysely'
import { describe, expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { BILLING_PRICES } from './billing-prices'
import {
  allowsStorageOverage,
  projectLimitForPlan,
  storageQuotaForPlan,
  workspaceStorageQuotaBytes,
  workspaceStorageQuotaSql,
} from './billing-plan.server'

describe('billing-plan', () => {
  test('billing prices keep the published prices', () => {
    expect(BILLING_PRICES.plus.jpy).toEqual({ month: 800, year: 8000 })
    expect(BILLING_PRICES.team.usd).toEqual({ month: 29, year: 290 })
  })
  test('allows storage overage for active plus and team subscriptions', () => {
    expect(allowsStorageOverage('free', 'active')).toBe(false)
    expect(allowsStorageOverage('plus', 'active')).toBe(true)
    expect(allowsStorageOverage('team', 'none')).toBe(false)
    expect(allowsStorageOverage('team', 'canceled')).toBe(false)
    expect(allowsStorageOverage('team', 'active')).toBe(true)
    expect(allowsStorageOverage('team', 'trialing')).toBe(true)
    expect(allowsStorageOverage('team', 'past_due')).toBe(true)
  })

  test('project limits match plan tiers', () => {
    expect(projectLimitForPlan('free')).toBe(5)
    expect(projectLimitForPlan('plus')).toBe(20)
    expect(projectLimitForPlan('team')).toBeNull()
  })

  test('storage quotas match plan tiers', () => {
    expect(storageQuotaForPlan('free')).toBe(100 * 1024 ** 2)
    expect(storageQuotaForPlan('plus')).toBe(10 * 1024 ** 3)
    expect(storageQuotaForPlan('team')).toBe(100 * 1024 ** 3)
    expect(storageQuotaForPlan(null)).toBe(100 * 1024 ** 2)
  })

  test('the SQL quota matches the TypeScript quota for each plan and upload switch', async () => {
    const { db, sqlite } = createMigratedInMemoryDb()
    try {
      for (const plan of ['free', 'plus', 'team'] as const)
        for (const enabled of [0, 1]) {
          const { rows } = await sql<{ quota: number }>`
            SELECT ${workspaceStorageQuotaSql('workspaces')} AS quota
            FROM (SELECT ${plan} AS plan, ${enabled} AS self_upload_enabled) workspaces
          `.execute(db)
          expect(rows[0]?.quota, `${plan}/${enabled}`).toBe(
            workspaceStorageQuotaBytes({ plan, self_upload_enabled: enabled }),
          )
        }
      expect(
        workspaceStorageQuotaBytes({ plan: 'team', self_upload_enabled: 0 }),
      ).toBe(0)
      expect(
        workspaceStorageQuotaBytes({ plan: 'team', self_upload_enabled: 1 }),
      ).toBe(storageQuotaForPlan('team'))
    } finally {
      sqlite.close()
    }
  })

  test('the database refuses a plan the app does not know', () => {
    const { sqlite } = createMigratedInMemoryDb()
    try {
      const insert = sqlite.prepare(
        `INSERT INTO workspaces (id, name, plan, created_at) VALUES (?, ?, ?, '2026-11-30T00:00:00.000Z')`,
      )
      insert.run('ws-free', 'Free', 'free')
      expect(() => insert.run('ws-bad', 'Bad', 'enterprise')).toThrow(
        /workspaces\.plan must be free, plus or team/,
      )
      expect(() =>
        sqlite
          .prepare(`UPDATE workspaces SET plan = 'gold' WHERE id = 'ws-free'`)
          .run(),
      ).toThrow(/workspaces\.plan must be free, plus or team/)
      sqlite
        .prepare(`UPDATE workspaces SET plan = 'team' WHERE id = 'ws-free'`)
        .run()
    } finally {
      sqlite.close()
    }
  })
})
