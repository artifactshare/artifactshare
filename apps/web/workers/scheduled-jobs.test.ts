import { describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import { scheduledJobForCron } from './scheduled-jobs'

describe('scheduledJobForCron', () => {
  test('scheduledJobForCron は表にある cron だけを振り分ける', () => {
    expect(scheduledJobForCron('*/5 * * * *')).toBe('slack-notifications')
    expect(scheduledJobForCron('0 17 * * *')).toBe('reconciliation')
    // 表にない cron を reconciliation とみなすと、reconciliation の cron を
    // 書き換えてもこのテストが通ってしまう。
    expect(scheduledJobForCron('0 18 * * *')).toBeNull()
    expect(scheduledJobForCron('*/10 * * * *')).toBeNull()
    expect(scheduledJobForCron('')).toBeNull()
    // Object の prototype のキーも cron ではない。
    expect(scheduledJobForCron('toString')).toBeNull()
    expect(scheduledJobForCron('constructor')).toBeNull()
  })

  test('wrangler.production.jsonc の crons が両 job を 1 つずつ覆う', async () => {
    // 設定と振り分けの契約: 本番デプロイが読む wrangler.production.jsonc の
    // cron 式が変わったときに、Slack 通知が止まったり日次リコンサイルが
    // 5 分間隔で走ったりする事故をテストで検知する。既定の wrangler.jsonc は
    // ローカルとプレビューの設定で、日次リコンサイルを持たない。
    const { readFile } = await import('node:fs/promises')
    const raw = await readFile(
      new URL('../wrangler.production.jsonc', import.meta.url),
      'utf8',
    )
    const cronsBlock = raw.match(/"crons":\s*\[([^\]]*)\]/)?.[1] ?? ''
    const crons = [...cronsBlock.matchAll(/"([^"]+)"/g)].map((m) => m[1])
    expect(crons.length).toBeGreaterThan(0)
    const jobs = crons.map((cron) => scheduledJobForCron(cron!))
    expect(jobs.filter((j) => j === 'slack-notifications')).toHaveLength(1)
    expect(jobs.filter((j) => j === 'reconciliation')).toHaveLength(1)
    // 本番の cron に、どの job にも対応しないものがない。
    expect(jobs.filter((j) => j === null)).toHaveLength(0)
  })
})
