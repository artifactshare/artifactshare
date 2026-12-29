import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import {
  firstShareSlackChannel,
  slackNotificationEnqueueQuery,
  processSlackNotificationOutbox,
} from './slack-notifications.server'

const postSlackWebhook = vi.fn()
vi.mock('./slack.server', () => ({ postSlackWebhook }))
vi.mock('cloudflare:workers', () => ({ env: {} }))

const AT = '2026-05-21T23:00:00.000Z'
const NOW = new Date('2026-05-22T00:00:00.000Z')
const PROJECTS = ['project-a', 'project-b'] as const

type ShareSeed = {
  id: string
  containerId?: string
  visibility?: string
  derivedTitle?: string | null
  titleOverride?: string | null
  ownerId?: string
  linkSuspendedAt?: string | null
  linkExpiresAt?: string | null
}

type OutboxSeed = {
  id: string
  shareableId: string
  containerId?: string
  createdAt?: string
  claimedAt?: string | null
  claimToken?: string | null
}

function seedWorld(
  options: {
    linkSharingEnabled?: number
    channels?: ReadonlyArray<string>
    channelErrorStatus?: number | null
  } = {},
) {
  const fixture = createMigratedInMemoryDb()
  const { sqlite } = fixture
  sqlite
    .prepare(
      `INSERT INTO workspaces (id, hd, name, created_at, link_sharing_enabled)
       VALUES ('ws1', 'example.com', 'Example', ?, ?)`,
    )
    .run(AT, options.linkSharingEnabled ?? 1)
  sqlite
    .prepare(
      `INSERT INTO users (
        id, email, email_verified, name, created_at, updated_at, workspace_id
      ) VALUES ('owner', 'owner@example.com', 1, 'Owner', ?, ?, 'ws1')`,
    )
    .run(AT, AT)
  for (const project of PROJECTS)
    sqlite
      .prepare(
        `INSERT INTO artifact_containers (
          id, workspace_id, kind, created_by_id, name, created_at, updated_at
        ) VALUES (?, 'ws1', 'project', 'owner', ?, ?, ?)`,
      )
      .run(project, project, AT, AT)
  for (const project of options.channels ?? PROJECTS)
    sqlite
      .prepare(
        `INSERT INTO container_slack_channels (
          container_id, webhook_url, channel_id, channel_name, slack_team_id,
          slack_team_name, created_at, updated_at, last_error_at,
          last_error_status
        ) VALUES (?, ?, ?, ?, 'T1', 'Team', ?, ?, ?, ?)`,
      )
      .run(
        project,
        `https://hooks.slack.test/${project}`,
        `C-${project}`,
        project,
        AT,
        AT,
        options.channelErrorStatus == null ? null : AT,
        options.channelErrorStatus ?? null,
      )
  return fixture
}

function seedUser(sqlite: DatabaseSync, id: string, name: string) {
  sqlite
    .prepare(
      `INSERT INTO users (
        id, email, email_verified, name, created_at, updated_at, workspace_id
      ) VALUES (?, ?, 1, ?, ?, ?, 'ws1')`,
    )
    .run(id, `${id}@example.com`, name, AT, AT)
}

function seedShare(sqlite: DatabaseSync, seed: ShareSeed) {
  sqlite
    .prepare(
      `INSERT INTO shareables (
        id, workspace_id, owner_user_id, name, derived_title, title_override,
        artifact_kind, visibility, created_at, updated_at, container_id,
        link_suspended_at, link_expires_at
      ) VALUES (?, 'ws1', ?, 'plan.md', ?, ?, 'markdown_page', ?, ?, ?, ?, ?,
        ?)`,
    )
    .run(
      seed.id,
      seed.ownerId ?? 'owner',
      seed.derivedTitle === undefined ? `Title ${seed.id}` : seed.derivedTitle,
      seed.titleOverride ?? null,
      seed.visibility ?? 'workspace',
      AT,
      AT,
      seed.containerId ?? 'project-a',
      seed.linkSuspendedAt ?? null,
      seed.linkExpiresAt ?? null,
    )
}

function seedOutbox(sqlite: DatabaseSync, seed: OutboxSeed) {
  sqlite
    .prepare(
      `INSERT INTO slack_notification_outbox (
        id, container_id, shareable_id, created_at, claimed_at, claim_token
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      seed.containerId ?? 'project-a',
      seed.shareableId,
      seed.createdAt ?? AT,
      seed.claimedAt ?? null,
      seed.claimToken ?? null,
    )
}

function outboxRows(sqlite: DatabaseSync) {
  return sqlite
    .prepare(
      `SELECT id, container_id, claim_token FROM slack_notification_outbox
       ORDER BY id`,
    )
    .all() as Array<{ id: string; container_id: string; claim_token: string }>
}

function channelErrors(sqlite: DatabaseSync) {
  return sqlite
    .prepare(
      `SELECT container_id, last_error_at, last_error_status
       FROM container_slack_channels ORDER BY container_id`,
    )
    .all()
}

async function process(
  db: ReturnType<typeof createMigratedInMemoryDb>['db'],
  options: { status?: number; now?: Date; claimToken?: string } = {},
) {
  const status = options.status ?? 200
  postSlackWebhook.mockReset()
  postSlackWebhook.mockResolvedValue({ ok: status === 200, status })
  await processSlackNotificationOutbox(db, {
    origin: 'https://example.test',
    now: options.now ?? NOW,
    claimToken: options.claimToken ?? 'token-a',
  })
  return postSlackWebhook.mock.calls.map(([url, text]) => ({ url, text }))
}

describe('slackNotificationEnqueueQuery', () => {
  const args = {
    containerId: 'project-a',
    visibility: 'project' as const,
    slackNotify: true,
    shareableId: 'shareable-a',
    now: '2026-05-22T00:00:00.000Z',
  }

  test('紐付けありプロジェクトへの visibility=project 投稿で行が入る', async () => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'shareable-a', visibility: 'project' })

    const enqueue = await slackNotificationEnqueueQuery(db, args)

    expect(enqueue.suppressed).toBe(false)
    await (
      enqueue.query as unknown as { execute: () => Promise<unknown> }
    ).execute()
    expect(outboxRows(sqlite)).toMatchObject([{ container_id: 'project-a' }])
    await db.destroy()
  })

  test.each([
    ['slackNotify=false', { slackNotify: false }],
    ['visibility=private', { visibility: 'private' as const }],
    ['containerId=null（ホーム投稿）', { containerId: null }],
  ])('%s では null', async (_label, override) => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'shareable-a', visibility: 'project' })

    await expect(
      slackNotificationEnqueueQuery(db, { ...args, ...override }),
    ).resolves.toEqual({
      query: null,
      suppressed: false,
    })
    await db.destroy()
  })

  test('紐付けなしプロジェクトでは null', async () => {
    const { db, sqlite } = seedWorld({ channels: [] })
    seedShare(sqlite, { id: 'shareable-a', visibility: 'project' })

    await expect(slackNotificationEnqueueQuery(db, args)).resolves.toEqual({
      query: null,
      suppressed: false,
    })
    await db.destroy()
  })

  test('404 失効中は enqueue を抑止する', async () => {
    const { db, sqlite } = seedWorld({ channelErrorStatus: 404 })
    seedShare(sqlite, { id: 'shareable-a', visibility: 'project' })

    await expect(slackNotificationEnqueueQuery(db, args)).resolves.toEqual({
      query: null,
      suppressed: true,
    })
    await db.destroy()
  })
})

describe('あとから共有したファイル', () => {
  function world() {
    const fixture = seedWorld()
    const edit = (column: 'visibility' | 'container_id', value: string) =>
      fixture.sqlite
        .prepare(`UPDATE shareables SET ${column} = ? WHERE id = 's1'`)
        .run(value)
    const send = async () => {
      const posts = await process(fixture.db, {
        now: new Date(),
        claimToken: crypto.randomUUID(),
      })
      return posts.map(({ url }) => url.split('/').at(-1))
    }
    return { ...fixture, edit, send }
  }

  test('プロジェクトの人が初めて見られるときに 1 回だけ流す', async () => {
    const { db, sqlite, edit, send } = world()
    seedShare(sqlite, { id: 's1', visibility: 'private' })
    expect(await firstShareSlackChannel(db, 'owner', 's1')).toBe('project-a')
    edit('visibility', 'project')
    expect(await send()).toEqual(['project-a'])
    edit('visibility', 'workspace')
    edit('visibility', 'private')
    expect(await firstShareSlackChannel(db, 'owner', 's1')).toBeNull()
    edit('visibility', 'project')
    expect(await send()).toEqual([])
    edit('container_id', 'project-b')
    expect(await send()).toEqual(['project-b'])
    await db.destroy()
  })

  test('送る前に別のプロジェクトへ移すと、移した先にだけ流す', async () => {
    const { db, sqlite, edit, send } = world()
    seedShare(sqlite, { id: 's1', visibility: 'private' })
    edit('visibility', 'project')
    edit('container_id', 'project-b')
    expect(await send()).toEqual(['project-b'])
    await db.destroy()
  })

  test('社内の全員が見られるファイルの移動では流さない', async () => {
    const { db, sqlite, edit, send } = world()
    seedShare(sqlite, { id: 's1', visibility: 'workspace' })
    edit('container_id', 'project-b')
    expect(await send()).toEqual([])
    await db.destroy()
  })
})

describe('processSlackNotificationOutbox', () => {
  test('タイトルと投稿者名の Slack 制御列がエスケープされる', async () => {
    const { db, sqlite } = seedWorld()
    seedUser(sqlite, 'tricky-owner', '<b>owner</b>')
    seedShare(sqlite, {
      id: 'share-1',
      titleOverride: 'ping <!channel> & <@U123>',
      ownerId: 'tricky-owner',
    })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })

    const posts = await process(db)

    expect(posts[0]!.text).toContain(
      'ping &lt;!channel&gt; &amp; &lt;@U123&gt;',
    )
    expect(posts[0]!.text).toContain('&lt;b&gt;owner&lt;/b&gt;')
    expect(posts[0]!.text).not.toContain('<!channel>')
    await db.destroy()
  })

  test('未処理 1 件を単票 postMessage し、成功後に行が消える', async () => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'share-1' })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })

    const posts = await process(db)

    expect(posts).toEqual([
      {
        url: 'https://hooks.slack.test/project-a',
        text: expect.stringContaining('Title share-1'),
      },
    ])
    expect(outboxRows(sqlite)).toEqual([])
    await db.destroy()
  })

  test('同一 container の複数行を 1 回の postMessage にまとめる', async () => {
    const { db, sqlite } = seedWorld()
    for (const index of [1, 2]) {
      seedShare(sqlite, { id: `share-${index}` })
      seedOutbox(sqlite, { id: `row-${index}`, shareableId: `share-${index}` })
    }

    const posts = await process(db)

    expect(posts).toHaveLength(1)
    expect(posts[0]!.text).toContain('2 件の新着')
    await db.destroy()
  })

  test('21 件以上では 20 件と「ほか N 件」を送る', async () => {
    const { db, sqlite } = seedWorld()
    for (let index = 0; index < 21; index++) {
      seedShare(sqlite, { id: `share-${index}` })
      seedOutbox(sqlite, { id: `row-${index}`, shareableId: `share-${index}` })
    }

    const posts = await process(db)

    expect(posts[0]!.text).toContain('21 件の新着')
    expect(posts[0]!.text).toContain('ほか 1 件')
    expect(posts[0]!.text.match(/https:\/\/example\.test\/a\//g)).toHaveLength(
      20,
    )
    await db.destroy()
  })

  test('claim 済み（15 分以内）の行は処理対象にならない', async () => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'share-1' })
    seedOutbox(sqlite, {
      id: 'row-1',
      shareableId: 'share-1',
      claimedAt: '2026-05-21T23:50:00.000Z',
      claimToken: 'token-b',
    })

    const posts = await process(db)

    expect(posts).toEqual([])
    expect(outboxRows(sqlite)).toMatchObject([{ claim_token: 'token-b' }])
    await db.destroy()
  })

  test('claim 時点で公開範囲が落ちた行は送信せず削除する', async () => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'share-1', visibility: 'private' })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })

    const posts = await process(db)

    expect(posts).toEqual([])
    expect(outboxRows(sqlite)).toEqual([])
    await db.destroy()
  })

  test('恒久エラー 404 では行を削除し、チャンネルを失効させる', async () => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'share-1' })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })

    await process(db, { status: 404 })

    expect(outboxRows(sqlite)).toEqual([])
    expect(channelErrors(sqlite)).toEqual([
      {
        container_id: 'project-a',
        last_error_at: '2026-05-22T00:00:00.000Z',
        last_error_status: 404,
      },
      {
        container_id: 'project-b',
        last_error_at: null,
        last_error_status: null,
      },
    ])
    await db.destroy()
  })

  test('HTTP 404 では同じ project の未 claim 行も破棄する', async () => {
    const { db, sqlite } = seedWorld()
    for (const index of [1, 2]) seedShare(sqlite, { id: `share-${index}` })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })
    seedOutbox(sqlite, {
      id: 'row-2',
      shareableId: 'share-2',
      claimedAt: '2026-05-21T23:50:00.000Z',
      claimToken: 'token-b',
    })

    await process(db, { status: 404 })

    expect(outboxRows(sqlite)).toEqual([])
    await db.destroy()
  })

  test('HTTP 410 (アーカイブ済み) も恒久エラーとして行を削除する', async () => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'share-1' })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })

    await process(db, { status: 410 })

    expect(outboxRows(sqlite)).toEqual([])
    await db.destroy()
  })

  test.each([
    ['ネットワーク断 (status 0)', 0],
    ['一時エラー ratelimited', 429],
    ['サーバーエラー', 500],
  ])('%s では行を残して再試行に回す', async (_label, status) => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'share-1' })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })

    await process(db, { status })

    expect(outboxRows(sqlite)).toMatchObject([
      { id: 'row-1', claim_token: 'token-a' },
    ])
    await db.destroy()
  })

  test('created_at から 24 時間超の行を破棄する', async () => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'share-1' })
    seedOutbox(sqlite, {
      id: 'row-1',
      shareableId: 'share-1',
      createdAt: '2026-05-20T23:59:59.000Z',
    })

    const posts = await process(db)

    expect(posts).toEqual([])
    expect(outboxRows(sqlite)).toEqual([])
    await db.destroy()
  })

  test('行削除は claim_token で限定し、別 token の行を消さない', async () => {
    const { db, sqlite } = seedWorld()
    for (const index of [1, 2]) seedShare(sqlite, { id: `share-${index}` })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })
    seedOutbox(sqlite, {
      id: 'row-2',
      shareableId: 'share-2',
      containerId: 'project-b',
      claimedAt: '2026-05-21T23:50:00.000Z',
      claimToken: 'token-b',
    })

    await process(db)

    expect(outboxRows(sqlite)).toMatchObject([
      { id: 'row-2', claim_token: 'token-b' },
    ])
    await db.destroy()
  })
})

describe('processSlackNotificationOutbox は送信時点の公開範囲で判断する', () => {
  async function outboxAfterSend(state: {
    visibility?: string
    containerId?: string
    linkSuspendedAt?: string | null
    linkExpiresAt?: string | null
    linkSharingEnabled?: number
  }) {
    const { db, sqlite } = seedWorld({
      linkSharingEnabled: state.linkSharingEnabled,
    })
    seedShare(sqlite, {
      id: 'share-1',
      derivedTitle: 'Launch plan',
      visibility: state.visibility,
      containerId: state.containerId,
      linkSuspendedAt: state.linkSuspendedAt,
      linkExpiresAt: state.linkExpiresAt,
    })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })
    const posts = await process(db)
    const remaining = outboxRows(sqlite)
    await db.destroy()
    return { posts, remaining }
  }

  test.each([
    ['workspace', {}],
    ['project', { visibility: 'project' }],
    [
      '有効なリンク',
      { visibility: 'link', linkExpiresAt: '2026-06-01T00:00:00.000Z' },
    ],
  ])('%s の作品はタイトルを送る', async (_label, state) => {
    const { posts, remaining } = await outboxAfterSend(state)
    expect(posts).toEqual([
      {
        url: 'https://hooks.slack.test/project-a',
        text: expect.stringContaining('Launch plan'),
      },
    ])
    expect(remaining).toEqual([])
  })

  test.each([
    ['private に変わった', { visibility: 'private' }],
    [
      'リンクが停止された',
      { visibility: 'link', linkSuspendedAt: '2026-05-21T23:30:00.000Z' },
    ],
    [
      'リンクの期限が切れた',
      { visibility: 'link', linkExpiresAt: '2026-05-21T23:59:00.000Z' },
    ],
    [
      'ワークスペースがリンク共有を止めた',
      { visibility: 'link', linkSharingEnabled: 0 },
    ],
    ['別のプロジェクトへ移動した', { containerId: 'project-b' }],
  ])('%s作品は送らず、行を消す', async (_label, state) => {
    const { posts, remaining } = await outboxAfterSend(state)
    expect(posts).toEqual([])
    expect(remaining).toEqual([])
  })

  test('再試行に回った行も、次の送信時点で private なら送らない', async () => {
    const { db, sqlite } = seedWorld()
    seedShare(sqlite, { id: 'share-1', derivedTitle: 'Launch plan' })
    seedOutbox(sqlite, { id: 'row-1', shareableId: 'share-1' })

    const first = await process(db, { status: 500 })
    expect(first).toHaveLength(1)
    expect(outboxRows(sqlite)).toMatchObject([{ id: 'row-1' }])

    await db
      .updateTable('shareables')
      .set({ visibility: 'private' })
      .where('id', '=', 'share-1')
      .execute()
    const retry = await process(db, {
      now: new Date(NOW.getTime() + 20 * 60 * 1000),
      claimToken: 'token-b',
    })

    expect(retry).toEqual([])
    expect(outboxRows(sqlite)).toEqual([])
    await db.destroy()
  })
})
