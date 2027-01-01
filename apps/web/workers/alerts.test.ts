import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import alerts from './alerts'

class MemoryKv {
  values = new Map<string, string>()
  metadata = new Map<string, unknown>()
  failNextPut = false

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null
  }

  async put(
    key: string,
    value: string,
    options?: { metadata?: unknown },
  ): Promise<void> {
    if (this.failNextPut) {
      this.failNextPut = false
      throw new Error('kv put failed')
    }
    this.values.set(key, value)
    this.metadata.set(key, options?.metadata)
  }

  async list({ prefix, cursor }: { prefix: string; cursor?: string }) {
    const pageSize = 3
    const names = [...this.values.keys()]
      .filter((name) => name.startsWith(prefix))
      .sort()
    const start = Number(cursor ?? 0)
    const end = start + pageSize
    return {
      keys: names
        .slice(start, end)
        .map((name) => ({ name, metadata: this.metadata.get(name) })),
      list_complete: end >= names.length,
      cursor: String(end),
    }
  }
}

type TestEnv = Parameters<NonNullable<typeof alerts.tail>>[1]

function testEnv(): TestEnv {
  return {
    ALERT_STATE: new MemoryKv() as unknown as KVNamespace,
    APP_ENV: 'production',
    SLACK_ALERT_WEBHOOK_URL: 'https://hooks.slack.com/services/T/B/C',
    LINK_OPS_ACTION_SECRET: 'ops-secret',
  }
}

function repeated(trace: TraceItem, count: number): TraceItem[] {
  return Array.from({ length: count }, () => trace)
}

function slackText(call = 0): string {
  const body = String(vi.mocked(fetch).mock.calls[call]?.[1]?.body)
  return (JSON.parse(body) as { blocks: Array<{ text: { text: string } }> })
    .blocks[0]!.text.text
}

async function digestAt(env: TestEnv, time: string): Promise<void> {
  await alerts.scheduled?.(
    { scheduledTime: Date.parse(time) } as ScheduledController,
    env,
  )
}

function fetchTrace(
  status: number,
  url = 'https://artifactshare.com/a/abc',
  timestamp = '2026-07-04T00:00:00Z',
): TraceItem {
  return {
    event: {
      request: {
        method: 'GET',
        url,
        headers: {
          authorization: 'Bearer secret-token',
        },
        getUnredacted() {
          return this
        },
      },
      response: { status },
    },
    eventTimestamp: Date.parse(timestamp),
    logs: [],
    exceptions: [],
    diagnosticsChannelEvents: [],
    scriptName: 'artifactshare',
    outcome: 'ok',
    executionModel: 'stateless',
    truncated: false,
    cpuTime: 0,
    wallTime: 0,
  } as TraceItem
}

function scheduledTrace(outcome: string, cron = '0 17 * * *'): TraceItem {
  return {
    ...fetchTrace(200),
    event: {
      cron,
      scheduledTime: Date.parse('2026-07-04T17:00:00Z'),
    },
    outcome,
  } as TraceItem
}

function exceptionTrace(): TraceItem {
  return {
    ...fetchTrace(200, 'https://artifactshare.com/private?token=secret'),
    exceptions: [
      {
        timestamp: Date.parse('2026-07-04T00:00:00Z'),
        name: 'D1_ERROR',
        message: 'contains private@example.com and secret-token',
        stack: 'stack contains private@example.com',
      },
    ],
    outcome: 'exception',
  } as TraceItem
}

function failedFetchTrace(outcome: string): TraceItem {
  return {
    ...fetchTrace(200, 'https://artifactshare.com/private?token=secret'),
    event: {
      request: {
        method: 'GET',
        url: 'https://artifactshare.com/private?token=secret',
        headers: {
          authorization: 'Bearer secret-token',
        },
        getUnredacted() {
          return this
        },
      },
    },
    outcome,
  } as TraceItem
}

function sandboxReportTrace(detail: unknown): TraceItem {
  const trace = fetchTrace(
    200,
    'https://artifactshare.com/api/shareables/abc123def4/sandbox-block-report',
  )
  trace.logs.push({
    message: ['artifactshare_sandbox_block_report', detail],
    level: 'warn',
    timestamp: Date.parse('2026-07-04T00:00:00Z'),
  })
  return trace
}

function authHangTrace(): TraceItem {
  const trace = fetchTrace(503, 'https://artifactshare.com/api/x')
  trace.logs.push({
    message: [
      'artifactshare_auth_hang',
      { route: 'getSession', initReady: false },
    ],
    level: 'warn',
    timestamp: Date.parse('2026-07-05T00:00:00Z'),
  })
  return trace
}

function linkReportTrace(detail: unknown): TraceItem {
  const trace = fetchTrace(
    200,
    'https://abc123def4.artifactshare.link/api/shareables/abc123def4/report',
  )
  trace.logs.push({
    message: ['artifactshare_link_report', detail],
    level: 'warn',
    timestamp: Date.parse('2026-09-06T00:00:00Z'),
  })
  return trace
}

function workspaceMigrationWaitTrace(detail: unknown): TraceItem {
  const trace = scheduledTrace('ok')
  trace.logs.push({
    message: ['artifactshare_workspace_migration_wait', detail],
    level: 'warn',
    timestamp: Date.parse('2026-07-04T00:00:00Z'),
  })
  return trace
}

function linkAbuseJudgmentTrace(detail: unknown): TraceItem {
  const trace = fetchTrace(200, 'https://artifactshare.com/a/abc123def4')
  trace.logs.push({
    message: ['artifactshare_link_abuse_judgment', detail],
    level: 'warn',
    timestamp: Date.parse('2026-09-06T00:00:00Z'),
  })
  return trace
}

describe('alerts tail worker', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.restoreAllMocks()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok', { status: 200 })),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('sends one Slack alert when 5xx reaches the burst threshold', async () => {
    const env = testEnv()

    await alerts.tail?.(
      [
        fetchTrace(500),
        fetchTrace(502),
        fetchTrace(503),
        fetchTrace(504),
        fetchTrace(500),
      ],
      env,
    )

    expect(fetch).toHaveBeenCalledTimes(1)
    const [, init] = vi.mocked(fetch).mock.calls[0]!
    expect(JSON.parse(String(init?.body)).text).toContain(
      '5xx エラーが続いています',
    )
  })

  test('does not count 5xx older than the window as a burst', async () => {
    const env = testEnv()
    vi.setSystemTime('2026-07-04T00:00:00Z')
    await alerts.tail?.(repeated(fetchTrace(500), 4), env)
    vi.setSystemTime('2026-07-04T00:05:01Z')
    await alerts.tail?.([fetchTrace(500)], env)
    expect(fetch).not.toHaveBeenCalled()

    await alerts.tail?.(repeated(fetchTrace(500), 4), env)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test('does not set success cooldown when Slack rejects an alert', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('bad webhook', { status: 500 }))
        .mockResolvedValueOnce(new Response('ok')),
    )
    const env = testEnv()
    const state = env.ALERT_STATE as unknown as MemoryKv

    await alerts.tail?.(
      [
        fetchTrace(500),
        fetchTrace(500),
        fetchTrace(500),
        fetchTrace(500),
        fetchTrace(500),
      ],
      env,
    )

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(
      [...state.values.keys()].some((key) => key.includes('/cooldown/')),
    ).toBe(false)

    for (const key of state.values.keys()) {
      if (key.includes('/slack-failure/')) state.values.delete(key)
    }
    await alerts.tail?.([fetchTrace(500)], env)

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(
      [...state.values.keys()].some((key) => key.includes('/cooldown/')),
    ).toBe(true)
  })

  test('alerts at once when the daily cron fails', async () => {
    await alerts.tail?.([scheduledTrace('exception')], testEnv())

    expect(fetch).toHaveBeenCalledTimes(1)
    const [, init] = vi.mocked(fetch).mock.calls[0]!
    expect(JSON.parse(String(init?.body)).text).toContain(
      '定期処理が失敗しました',
    )
  })

  test('sends a PII-free alert for a new workspace migration wait', async () => {
    await alerts.tail?.(
      [
        workspaceMigrationWaitTrace({
          revision: 1,
        }),
      ],
      testEnv(),
    )

    expect(fetch).toHaveBeenCalledTimes(1)
    const [, init] = vi.mocked(fetch).mock.calls[0]!
    const payload = JSON.stringify(JSON.parse(String(init?.body)))
    expect(payload).toContain('ワークスペースの移行が確認待ちです')
    expect(payload).not.toMatch(/@|domain|workspace_id|user_id/u)
  })

  test('deduplicates one unresolved wait but alerts on a new generation', async () => {
    const env = testEnv()
    const first = workspaceMigrationWaitTrace({
      revision: 1,
    })

    await alerts.tail?.([first, first], env)
    await alerts.tail?.(
      [
        workspaceMigrationWaitTrace({
          revision: 2,
        }),
      ],
      env,
    )

    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test('ignores malformed workspace migration wait markers', async () => {
    await alerts.tail?.(
      [
        workspaceMigrationWaitTrace({
          revision: 'customer@example.com',
        }),
      ],
      testEnv(),
    )

    expect(fetch).not.toHaveBeenCalled()
  })

  test.each([
    {
      name: 'an exception',
      trace: exceptionTrace(),
      line: '内部エラー: 1 件（/private D1_ERROR 1 件）',
    },
    {
      name: 'a file that did not display',
      trace: sandboxReportTrace({
        artifactId: 'abc123def4',
        failureType: 'timeout',
        confirmedAt: '2026-07-04T00:00:00.000Z',
      }),
      line: 'ファイル表示の失敗: 1 件（abc123def4 timeout 1 件）',
    },
    {
      name: 'an auth call that never answered',
      trace: authHangTrace(),
      line: 'ログイン確認の無応答: 1 件（getSession（初期化前） 1 件）',
    },
    {
      name: 'a request stopped by a limit',
      trace: failedFetchTrace('exceededCpu'),
      line: '処理の異常終了: 1 件（/private exceededCpu 1 件）',
    },
    {
      name: 'a single failure of the five-minute cron',
      trace: scheduledTrace('exception', '*/5 * * * *'),
      line: '定期処理の失敗: 1 件（*/5 * * * * 1 件）',
    },
    {
      name: 'a 5xx response',
      trace: fetchTrace(503),
      line: '5xx エラー: 1 件（/a/abc 503 1 件）',
    },
  ])('holds $name for the daily digest', async ({ trace, line }) => {
    const env = testEnv()
    vi.setSystemTime('2026-07-04T00:00:00Z')
    await alerts.tail?.([trace], env)
    expect(fetch).not.toHaveBeenCalled()

    await digestAt(env, '2026-07-05T00:00:00Z')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(slackText()).toContain(line)
    expect(slackText()).not.toMatch(
      /token=secret|secret-token|private@example\.com|stack contains/u,
    )
  })

  test('totals repeated occurrences once and stays silent on an empty day', async () => {
    const env = testEnv()
    vi.setSystemTime('2026-07-04T00:00:00Z')
    await alerts.tail?.(
      [
        ...repeated(failedFetchTrace('exceededCpu'), 3),
        failedFetchTrace('exceededMemory'),
      ],
      env,
    )
    await digestAt(env, '2026-07-05T00:00:00Z')
    expect(slackText()).toContain(
      '処理の異常終了: 4 件（/private exceededCpu 3 件、/private exceededMemory 1 件）',
    )

    await digestAt(env, '2026-07-06T00:00:00Z')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test('puts occurrences of a digest Slack rejected into the next one', async () => {
    const env = testEnv()
    vi.setSystemTime('2026-07-04T00:00:00Z')
    await alerts.tail?.([exceptionTrace()], env)
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 500 }))
    await expect(digestAt(env, '2026-07-04T12:00:00Z')).rejects.toThrow()

    await digestAt(env, '2026-07-05T12:00:00Z')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(slackText(1)).toContain('内部エラー: 1 件')
  })

  test('alerts once when internal errors pile up within the hour', async () => {
    const env = testEnv()
    await alerts.tail?.(repeated(exceptionTrace(), 4), env)
    expect(fetch).not.toHaveBeenCalled()

    await alerts.tail?.(repeated(exceptionTrace(), 3), env)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(slackText()).toContain('内部エラーが続いています')
  })

  test('alerts when the five-minute cron fails twice in a row', async () => {
    const env = testEnv()
    vi.setSystemTime('2026-07-04T00:00:00Z')
    await alerts.tail?.([scheduledTrace('exception', '*/5 * * * *')], env)
    vi.setSystemTime('2026-07-04T00:05:00Z')
    await alerts.tail?.([scheduledTrace('exception', '*/5 * * * *')], env)

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(slackText()).toContain('定期処理の失敗が続いています')
  })

  test('keeps a dropped connection out of the digest unless the request failed', async () => {
    const env = testEnv()
    vi.setSystemTime('2026-07-04T00:00:00Z')
    const dropped = (status: number) => ({
      ...fetchTrace(status, 'https://artifactshare.com/assets/app.js'),
      exceptions: [
        { timestamp: 0, name: 'Error', message: 'Network connection lost.' },
      ],
    })
    await alerts.tail?.([dropped(200)], env)
    await digestAt(env, '2026-07-05T00:00:00Z')
    expect(fetch).not.toHaveBeenCalled()

    vi.setSystemTime('2026-07-05T01:00:00Z')
    await alerts.tail?.([dropped(500)], env)
    await digestAt(env, '2026-07-06T00:00:00Z')
    expect(slackText()).toContain('5xx エラー: 1 件')
  })

  test('sends an urgent alert even when the same request threw', async () => {
    const trace = linkReportTrace({
      shareableId: 'abc123def4',
      workspaceId: 'V1StGXR8_Z5jdHi6B-myT',
      reason: 'phishing',
      viewerUrl: 'https://abc123def4.artifactshare.link/',
    })
    trace.exceptions.push({ timestamp: 0, name: 'Error', message: 'x' })
    await alerts.tail?.([trace], testEnv())
    expect(slackText()).toContain('共有リンクが通報されました')
  })

  test('ignores a malformed sandbox report', async () => {
    const env = testEnv()
    vi.setSystemTime('2026-07-04T00:00:00Z')
    await alerts.tail?.(
      [
        sandboxReportTrace({
          artifactId: 'bad',
          failureType: 'timeout',
          confirmedAt: '2026-02-30T00:00:00.000Z',
        }),
      ],
      env,
    )
    await digestAt(env, '2026-07-05T00:00:00Z')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('alerts immediately for a valid link report and cools down per artifact', async () => {
    const env = testEnv()
    const trace = linkReportTrace({
      shareableId: 'abc123def4',
      workspaceId: 'V1StGXR8_Z5jdHi6B-myT',
      reason: 'phishing',
      viewerUrl: 'https://abc123def4.artifactshare.link/',
    })

    await alerts.tail?.([trace, trace], env)

    expect(fetch).toHaveBeenCalledTimes(1)
    const body = JSON.stringify(
      JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)),
    )
    expect(body).toContain('共有リンクが通報されました')
    expect(body).toContain('abc123def4')
    expect(body).toContain('フィッシング')
  })

  test.each([
    {
      shareableId: 'bad',
      workspaceId: 'V1StGXR8_Z5jdHi6B-myT',
      reason: 'phishing',
      viewerUrl: 'https://bad.artifactshare.link/',
    },
    {
      shareableId: 'abc123def4',
      workspaceId: 'V1StGXR8_Z5jdHi6B-myT',
      reason: 'spam',
      viewerUrl: 'https://abc123def4.artifactshare.link/',
    },
    {
      shareableId: 'abc123def4',
      workspaceId: 'V1StGXR8_Z5jdHi6B-myT',
      reason: 'malware',
      viewerUrl: 'https://evil.example/',
    },
  ])('ignores malformed link report markers', async (detail) => {
    await alerts.tail?.([linkReportTrace(detail)], testEnv())
    expect(fetch).not.toHaveBeenCalled()
  })

  test('alerts on a link abuse judgment with artifact and manage links', async () => {
    await alerts.tail?.(
      [
        linkAbuseJudgmentTrace({
          shareableId: 'abc123def4',
          workspaceId: 'ws-1',
          trigger: 'ad_click',
          risk: 'high',
          reason: 'fake_download',
          impersonatedBrand: 'ChatGPT',
          externalTargets: ['download.example.test'],
          manageUrl: 'https://artifactshare.com/a/abc123def4',
          source: { kind: 'judgment', id: 'judgment-1' },
        }),
      ],
      testEnv(),
    )

    expect(fetch).toHaveBeenCalledTimes(1)
    const body = JSON.stringify(
      JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)),
    )
    expect(body).toContain('危険度: 高')
    expect(body).toContain('fake_download')
    expect(body).toContain('abc123def4.artifactshare.link')
    expect(body).toContain('artifactshare.com/a/abc123def4')
    expect(body).toContain('download.example.test')
    expect(body).toContain('公開範囲は変えていません')
  })

  test.each([
    { risk: 'low', alerts: 0 },
    { risk: 'medium', alerts: 1 },
    { risk: 'high', alerts: 1 },
  ])(
    'sends $alerts alerts for a $risk-risk link abuse judgment',
    async ({ risk, alerts: expected }) => {
      await alerts.tail?.(
        [
          linkAbuseJudgmentTrace({
            shareableId: 'abc123def4',
            workspaceId: 'ws-1',
            trigger: 'ad_click',
            risk,
            reason: 'ordinary educational content',
            impersonatedBrand: null,
            externalTargets: [],
            manageUrl: 'https://artifactshare.com/a/abc123def4',
            source: { kind: 'judgment', id: 'judgment-1' },
          }),
        ],
        testEnv(),
      )

      expect(fetch).toHaveBeenCalledTimes(expected)
    },
  )

  test('bounds link abuse alert block text and summarizes external targets', async () => {
    const targets = Array.from(
      { length: 50 },
      (_, index) => `host-${index}.example.test`,
    )
    await alerts.tail?.(
      [
        linkAbuseJudgmentTrace({
          shareableId: 'abc123def4',
          workspaceId: 'ws-1',
          trigger: 'manual',
          risk: 'medium',
          reason: '&'.repeat(500),
          impersonatedBrand: null,
          externalTargets: targets,
          manageUrl: 'https://artifactshare.com/a/abc123def4',
          source: { kind: 'judgment', id: 'judgment-1' },
        }),
      ],
      testEnv(),
    )

    const payload = JSON.parse(
      String(vi.mocked(fetch).mock.calls[0]![1]?.body),
    ) as { blocks: Array<{ text: { text: string } }> }
    const blockText = payload.blocks[0]?.text.text ?? ''
    expect(blockText.length).toBeLessThan(3_000)
    expect(blockText).toContain('host-9.example.test、ほか 40 件')
    expect(blockText).not.toContain('host-10.example.test')
    expect(blockText).not.toContain('&amp;'.repeat(301))
  })

  test('truncates link abuse reasons at a code-point boundary before escaping', async () => {
    await alerts.tail?.(
      [
        linkAbuseJudgmentTrace({
          shareableId: 'abc123def4',
          workspaceId: 'ws-1',
          trigger: 'manual',
          risk: 'medium',
          reason: `${'&'.repeat(299)}😀tail`,
          impersonatedBrand: null,
          externalTargets: [],
          manageUrl: 'https://artifactshare.com/a/abc123def4',
          source: { kind: 'judgment', id: 'judgment-1' },
        }),
      ],
      testEnv(),
    )

    const body = String(vi.mocked(fetch).mock.calls[0]![1]?.body)
    expect(body).toContain(`${'&amp;'.repeat(299)}😀`)
    expect(body).not.toContain('tail')
  })

  test('applies link abuse alert cooldown per shareable and ignores malformed markers', async () => {
    const env = testEnv()
    const detail = {
      shareableId: 'abc123def4',
      workspaceId: 'ws-1',
      trigger: 'manual',
      risk: 'medium',
      reason: 'judgment_failed',
      impersonatedBrand: null,
      externalTargets: [],
      manageUrl: 'https://artifactshare.com/a/abc123def4',
      source: { kind: 'judgment', id: 'judgment-1' },
    }
    await alerts.tail?.(
      [
        linkAbuseJudgmentTrace({
          ...detail,
          manageUrl: 'https://evil.example/',
        }),
      ],
      env,
    )
    expect(fetch).not.toHaveBeenCalled()
    await alerts.tail?.(
      [linkAbuseJudgmentTrace(detail), linkAbuseJudgmentTrace(detail)],
      env,
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test.each(['canceled', 'responseStreamDisconnected'])(
    'does not alert when the client disconnects (%s)',
    async (outcome) => {
      await alerts.tail?.([failedFetchTrace(outcome)], testEnv())

      expect(fetch).not.toHaveBeenCalled()
    },
  )

  test('stays silent on an auth call that was only slow', async () => {
    const trace = fetchTrace(200, 'https://artifactshare.com/projects')
    trace.logs.push({
      message: ['artifactshare_auth_slow', { route: 'getSession' }],
      level: 'warn',
      timestamp: Date.parse('2026-07-05T00:00:00Z'),
    })

    await alerts.tail?.([trace], testEnv())

    expect(fetch).not.toHaveBeenCalled()
  })

  test('keeps processing later events when one alert event fails', async () => {
    const env = testEnv()
    const state = env.ALERT_STATE as unknown as MemoryKv
    state.failNextPut = true

    await alerts.tail?.([fetchTrace(500), scheduledTrace('exception')], env)

    expect(fetch).toHaveBeenCalledTimes(1)
    const [, init] = vi.mocked(fetch).mock.calls[0]!
    expect(JSON.parse(String(init?.body)).text).toContain(
      '定期処理が失敗しました',
    )
  })

  test('skips Slack when webhook secret is missing', async () => {
    const env = testEnv()
    delete env.SLACK_ALERT_WEBHOOK_URL

    await alerts.tail?.([scheduledTrace('exception')], env)

    expect(fetch).not.toHaveBeenCalled()
  })
})

function linkSuspensionTrace(detail: unknown): TraceItem {
  const trace = fetchTrace(303, 'https://artifactshare.com/ops/link/abc123def4')
  trace.logs.push({
    message: ['artifactshare_link_suspension', detail],
    level: 'warn',
    timestamp: Date.parse('2026-09-07T00:00:00Z'),
  })
  return trace
}

describe('link suspension alerts', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok', { status: 200 })),
    )
  })

  test('announces an operator pause, a resume, and an owner appeal', async () => {
    const workspaceId = 'w'.repeat(21)
    await alerts.tail?.(
      [
        linkSuspensionTrace({
          action: 'suspend',
          shareableId: 'abc123def4',
          workspaceId,
          source: { kind: 'judgment', id: 'judgment-1' },
          notifications: { sent: 1, failed: 0, skipped: 0 },
        }),
      ],
      testEnv(),
    )
    await alerts.tail?.(
      [
        linkSuspensionTrace({
          action: 'resume',
          shareableId: 'abc123def4',
          workspaceId,
          source: { kind: 'appeal', id: 'appeal-1' },
          notifications: { sent: 0, failed: 1, skipped: 0 },
        }),
      ],
      testEnv(),
    )
    const appeal = fetchTrace(
      200,
      'https://artifactshare.com/api/shareables/abc123def4/appeal',
    )
    appeal.logs.push({
      message: [
        'artifactshare_link_appeal',
        {
          shareableId: 'abc123def4',
          workspaceId,
          manageUrl: 'https://artifactshare.com/a/abc123def4',
          message: 'This is our internal report.',
          source: { kind: 'appeal', id: 'appeal-1' },
        },
      ],
      level: 'warn',
      timestamp: Date.parse('2026-09-07T00:00:00Z'),
    })
    await alerts.tail?.([appeal], testEnv())
    expect(fetch).toHaveBeenCalledTimes(3)
    const bodies = vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => String(init?.body))
    expect(bodies[0]).toContain('共有を止めました')
    expect(bodies[0]).toContain('送信 1 件、失敗 0 件、対象外 0 件')
    expect(bodies[1]).toContain('共有を再開しました')
    expect(bodies[1]).toContain('送信 0 件、失敗 1 件、対象外 0 件')
    expect(bodies[2]).toContain('共有の再開依頼が届いています')
    expect(bodies[2]).toContain('This is our internal report.')
    expect(bodies[2]).toContain('共有を再開する')
  })

  test('drops suspension and appeal logs with an unexpected shape', async () => {
    await alerts.tail?.(
      [
        linkSuspensionTrace({
          action: 'delete',
          shareableId: 'abc123def4',
          workspaceId: 'w'.repeat(21),
          source: { kind: 'judgment', id: 'judgment-1' },
          notifications: { sent: 1, failed: 0, skipped: 0 },
        }),
        linkSuspensionTrace({
          action: 'suspend',
          shareableId: 'abc123def4',
          workspaceId: 'w'.repeat(21),
          ownerNotice: 'sent',
        }),
      ],
      testEnv(),
    )
    const appeal = fetchTrace(200, 'https://artifactshare.com/a/abc123def4')
    appeal.logs.push({
      message: [
        'artifactshare_link_appeal',
        {
          shareableId: 'abc123def4',
          workspaceId: 'w'.repeat(21),
          manageUrl: 'https://artifactshare.com/a/abc123def4',
          message: 'x',
          actionUrl: 'https://evil.example/ops/link/abc123def4?token=abc',
        },
      ],
      level: 'warn',
      timestamp: Date.parse('2026-09-07T00:00:00Z'),
    })
    await alerts.tail?.([appeal], testEnv())
    expect(fetch).not.toHaveBeenCalled()
  })

  test('shows the signed operator link on a judgment when present', async () => {
    await alerts.tail?.(
      [
        linkAbuseJudgmentTrace({
          shareableId: 'abc123def4',
          workspaceId: 'ws-1',
          trigger: 'manual',
          risk: 'medium',
          reason: 'suspicious_form',
          impersonatedBrand: null,
          externalTargets: [],
          manageUrl: 'https://artifactshare.com/a/abc123def4',
          source: { kind: 'judgment', id: 'judgment-1' },
        }),
      ],
      testEnv(),
    )
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).toContain(
      '共有を止める、または再開する',
    )
  })

  test('omits production operator links from public-preview alerts', async () => {
    const env = testEnv()
    env.APP_ENV = 'development'
    await alerts.tail?.(
      [
        linkAbuseJudgmentTrace({
          shareableId: 'abc123def4',
          workspaceId: 'ws-1',
          trigger: 'manual',
          risk: 'medium',
          reason: 'suspicious_form',
          impersonatedBrand: null,
          externalTargets: [],
          manageUrl: 'https://artifactshare.com/a/abc123def4',
          source: { kind: 'judgment', id: 'judgment-1' },
        }),
      ],
      env,
    )
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(slackText()).not.toContain('/ops/link/')
  })
})
