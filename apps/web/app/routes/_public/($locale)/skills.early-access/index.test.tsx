import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { d1OnSqlite } from '~/test/d1-on-sqlite'
import { renderLocaleMarkup } from '~/test/locale-render'
import { routeContext } from '~/test/route-args'
import type { SessionUser } from '~/lib/user'

const runtime = vi.hoisted(() => ({ env: {} as Record<string, unknown> }))

vi.mock('cloudflare:workers', () => ({ env: runtime.env }))

import { EarlyAccessPage } from './+components/early-access-page'
import { action, loader } from './index'

const ORIGIN = 'https://artifactshare.example'
const AT = '2026-12-10T01:00:00.000Z'

function user(id: string, workspaceId = 'ws1'): SessionUser {
  return {
    id,
    email: `${id}@example.com`,
    emailVerified: true,
    name: id,
    image: null,
    workspaceId,
    hd: null,
    msTenantId: null,
    locale: 'ja',
    kind: 'human',
  }
}

let sqlite: DatabaseSync
const fetchMock = vi.fn()

beforeEach(() => {
  ;({ sqlite } = createMigratedInMemoryDb())
  for (const key of Object.keys(runtime.env)) delete runtime.env[key]
  Object.assign(runtime.env, {
    DB: d1OnSqlite(sqlite),
    BETTER_AUTH_URL: ORIGIN,
    SLACK_ALERT_WEBHOOK_URL: 'https://hooks.example/waitlist',
  })
  fetchMock.mockReset().mockResolvedValue(new Response('ok'))
  vi.stubGlobal('fetch', fetchMock)
  sqlite.exec(`
    INSERT INTO workspaces (id, name, created_at, plan) VALUES
      ('ws1', 'Sample Inc', '${AT}', 'team'),
      ('ws2', 'Design', '${AT}', 'plus');
    INSERT INTO users (id, email, name, created_at, updated_at, workspace_id, locale) VALUES
      ('owner', 'owner@example.com', 'Tanaka', '${AT}', '${AT}', 'ws1', 'ja'),
      ('admin', 'admin@example.com', 'Suzuki', '${AT}', '${AT}', 'ws1', 'ja'),
      ('member', 'member@example.com', 'Kato', '${AT}', '${AT}', 'ws1', 'ja');
    INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES
      ('ws1', 'owner', 'owner', 'active', '${AT}', '${AT}'),
      ('ws1', 'admin', 'admin', 'active', '${AT}', '${AT}'),
      ('ws1', 'member', 'member', 'active', '${AT}', '${AT}');
  `)
})

function load(path: string, who: string | null, locale?: 'ja') {
  const request = new Request(
    `${ORIGIN}${locale ? '/ja' : ''}/skills/early-access${path}`,
  )
  return loader({
    request,
    url: new URL(request.url),
    params: locale ? { locale } : {},
    context: routeContext({ user: who ? user(who) : null }),
  } as never)
}

async function submit(
  who: string,
  entries: Array<[string, string]>,
  query = '',
) {
  const request = new Request(`${ORIGIN}/skills/early-access${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(entries),
  })
  return (await action({
    request,
    url: new URL(request.url),
    params: {},
    context: routeContext({ user: user(who) }),
  } as never)) as unknown
}

const valid: Array<[string, string]> = [
  ['intent', 'submit'],
  ['workspaceId', 'ws1'],
  ['useCases', 'tech-docs'],
  ['aiTools', 'claude'],
  ['note', 'Formats differ.'],
]

type Loaded = Awaited<ReturnType<typeof loader>>

function render(
  data: Loaded,
  result: Parameters<typeof EarlyAccessPage>[0]['result'] = null,
  locale: 'ja' | 'en' = 'ja',
) {
  return renderLocaleMarkup(
    <EarlyAccessPage model={data.model} notice={data.notice} result={result} />,
    { locale },
  )
}

function statusOf(response: unknown): number {
  if (response instanceof Response) return response.status
  return (response as { init?: { status?: number } }).init?.status ?? 200
}

describe('skills early access page', () => {
  test('sends visitors to the skills introduction once skills are on for everyone', async () => {
    runtime.env.DEV_FLAGS = 'skills'
    const response = (await load('?from=release-note', null, 'ja').catch(
      (thrown: unknown) => thrown,
    )) as Response
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/ja/skills/start')
  })

  test('a signed-out visitor sees the explanation and a sign-in link back here', async () => {
    const data = await load('?from=release-note', null, 'ja')
    expect(data.model).toEqual({
      kind: 'signed-out',
      signInHref: `/sign-in?next=${encodeURIComponent('/ja/skills/early-access?from=release-note')}`,
    })
    const html = render(data)
    expect(html).toContain('ログインして申し込む')
    expect(html).toContain('Free プランでも申し込めます。')
    expect(html).toContain(
      'スキルは、AI が資料を作るときに従う社内の決まりです。',
    )
    expect(html).not.toContain('結果の送り先')
  })

  test('an owner sees the form with the workspace and the result address', async () => {
    const data = await load('', 'owner')
    const html = render(data)
    expect(html).toContain('Sample Inc（Team・3 人）')
    expect(html).toContain('owner@example.com')
    expect(html).toContain('Sample Incで申し込む')
    expect(html).toContain('技術文書・振り返り')
    expect(html).toContain('Claude Code')
    expect(html).toContain(
      '有効にするワークスペースと、使い方を教えてください。',
    )
    expect(html).not.toMatch(/<label[^>]*for="early-access-(workspace|email)"/)
    expect(html).toMatch(
      /role="group"[^>]*aria-labelledby="early-access-workspace-label"/,
    )
    expect(html).toMatch(
      /role="group"[^>]*aria-labelledby="early-access-email-label"/,
    )
    expect(html).not.toContain('aria-live')
  })

  test('a member is told who can apply', async () => {
    const data = await load('', 'member')
    expect(data.model).toMatchObject({
      kind: 'member',
      owner: 'Tanaka',
      admins: ['Suzuki'],
    })
    const html = render(data)
    expect(html).toContain('申し込みはワークスペースの所有者か管理者が行います')
    expect(html).toContain('所有者: Tanaka ・ 管理者: Suzuki')
    expect(html).toContain('リンクをコピー')
    expect(html).not.toContain('で申し込む')
  })

  test('an invalid post comes back with field errors on the fields and the answers kept', async () => {
    const note = 'x'.repeat(501)
    const result = await submit('owner', [
      ['intent', 'submit'],
      ['workspaceId', 'ws1'],
      ['useCases', 'minutes'],
      ['note', note],
    ])
    expect(statusOf(result)).toBe(400)
    const body = (result as { data: Parameters<typeof render>[1] }).data
    const html = render(await load('', 'owner'), body)
    expect(html).not.toContain('data-slot="alert"')
    expect(html).not.toContain('role="alert"')
    expect(html.match(/1 つ以上選んでください。/g)).toHaveLength(1)
    const checkboxes = (group: string) =>
      [...html.matchAll(/<button[^>]*role="checkbox"[^>]*>/g)]
        .map(([tag]) => tag)
        .filter((tag) => tag.includes(`id="early-access-${group}-`))
    expect(checkboxes('aiTools')).toHaveLength(7)
    for (const tag of checkboxes('aiTools')) {
      expect(tag).toContain('aria-invalid="true"')
      expect(tag).toContain('aria-describedby="early-access-aiTools-error"')
    }
    expect(checkboxes('useCases')).not.toHaveLength(0)
    for (const tag of checkboxes('useCases'))
      expect(tag).not.toMatch(/ aria-(invalid|describedby)="/)
    expect(html.match(/<fieldset[^>]*data-invalid="true"/g)).toHaveLength(1)
    expect(html).not.toMatch(/<fieldset[^>]*aria-describedby/)
    expect(html).toContain('500 文字以内で書いてください。')
    expect(html).toMatch(
      /<textarea[^>]*aria-invalid="true"[^>]*>x+<\/textarea>/,
    )
    expect(html).toContain(`>${note}</textarea>`)
    expect(html).toMatch(
      /aria-checked="true"[^>]*id="early-access-useCases-minutes"/,
    )
    expect(html).toMatch(
      /aria-checked="false"[^>]*id="early-access-useCases-tech-docs"/,
    )
    expect(html).toContain('<option value="minutes" selected="">')
  })

  test('applying shows pending, notifies Slack without email or note, and can be edited', async () => {
    const response = await submit('owner', valid, '?from=release-note')
    expect(statusOf(response)).toBe(303)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const posted = String(init.body)
    expect(posted).toContain('Sample Inc')
    expect(posted).not.toContain('owner@example.com')
    expect(posted).not.toContain('Formats differ.')
    const source = sqlite
      .prepare('SELECT source FROM skill_early_access_requests')
      .get()
    expect(source).toEqual({ source: 'release-note' })

    const pending = await load('', 'admin')
    expect(pending.model).toMatchObject({
      kind: 'applicant',
      form: null,
      statuses: [{ kind: 'pending', workspaceName: 'Sample Inc' }],
    })
    const html = render(pending)
    expect(html).toContain('「Sample Inc」の申し込みを確認しています')
    expect(html).not.toContain(
      'スキルは、AI が資料を作るときに従う社内の決まりです。',
    )
    expect(html).not.toContain(
      '有効にするワークスペースと、使い方を教えてください。',
    )
    expect(html).toContain('内容を直す')
    expect(html).toContain('申し込みを取り下げる…')

    const requestId =
      pending.model.kind === 'applicant' &&
      pending.model.statuses[0]?.kind === 'pending'
        ? pending.model.statuses[0].requestId
        : ''
    const editing = await load(`?edit=${requestId}`, 'owner')
    expect(editing.model).toMatchObject({
      form: {
        editing: {
          useCases: ['tech-docs'],
          aiTools: ['claude'],
          note: 'Formats differ.',
        },
      },
    })
    expect(render(editing)).toContain('内容を更新する')

    const fromRelease = await load('?from=release-note', 'owner')
    expect(render(fromRelease)).toContain(
      `?from=release-note&amp;edit=${requestId}"`,
    )
    const editingFromRelease = await load(
      `?from=release-note&edit=${requestId}`,
      'owner',
    )
    expect(render(editingFromRelease)).toMatch(/href="\/?\?from=release-note"/)

    const updated = await submit('owner', [...valid, ['useCases', 'minutes']])
    expect(statusOf(updated)).toBe(303)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('approved and declined states read from the latest decision', async () => {
    await submit('owner', valid)
    sqlite.exec(
      `UPDATE skill_early_access_requests SET status = 'declined', decline_reason = 'Not yet.', decided_at = '${new Date().toISOString()}'`,
    )
    const declined = render(await load('', 'owner'))
    expect(declined).toContain('Sample Incの申し込みは今回見送りました')
    expect(declined).toContain('<span lang="ja">Not yet.</span>')
    expect(declined).toContain('support@artifactshare.com')
    expect(statusOf(await submit('owner', valid))).toBe(409)

    sqlite.exec(
      `UPDATE skill_early_access_requests SET decline_reason = 'For now, we are turning skills on first for workspaces that already make documents with AI.'`,
    )
    const template = await load('', 'owner')
    expect(render(template)).toContain(
      'いまは社内で AI を使って資料を作っているワークスペースから順に有効にしています。',
    )
    expect(render(template, null, 'en')).toContain(
      'For now, we are turning skills on first for workspaces that already make documents with AI.',
    )
    expect(render(template, null, 'en')).not.toContain('いまは社内で')

    sqlite.exec(
      `UPDATE skill_early_access_requests SET status = 'approved', decline_reason = NULL`,
    )
    const approved = render(await load('', 'owner'))
    expect(approved).toContain('Sample Incでスキルを使えます')
    expect(approved).toContain('スキルの設定を開く')
    expect(approved).toContain('href="/settings/workspace-skills"')
  })

  test('the sixth submission in an hour is refused with 429', async () => {
    for (let i = 0; i < 5; i++) await submit('owner', valid)
    const refused = await submit('owner', valid)
    expect(statusOf(refused)).toBe(429)
    expect(
      render(await load('', 'owner'), (refused as { data: never }).data),
    ).toContain('短い時間に何度も送信されました。')
  })

  test('a withdrawn application can be made again', async () => {
    await submit('owner', valid)
    const id = (
      sqlite.prepare('SELECT id FROM skill_early_access_requests').get() as {
        id: string
      }
    ).id
    const response = await submit('member', [
      ['intent', 'withdraw'],
      ['requestId', id],
    ])
    expect(statusOf(response)).toBe(409)
    expect((response as { data: unknown }).data).toEqual({
      error: 'withdraw-failed',
      requestId: id,
    })
    const withdrawn = await submit('admin', [
      ['intent', 'withdraw'],
      ['requestId', id],
    ])
    expect(statusOf(withdrawn)).toBe(303)
    const again = await submit('admin', [
      ['intent', 'withdraw'],
      ['requestId', id],
    ])
    expect(statusOf(again)).toBe(303)
    const page = await load('?done=withdrawn', 'owner')
    const html = render(page)
    expect(html).toContain('申し込みを取り下げました。')
    expect(html).toContain('Sample Incで申し込む')
  })

  test('the English page uses the English catalog', async () => {
    const html = render(await load('', null), null, 'en')
    expect(html).toContain('Sign in to apply')
  })
})
