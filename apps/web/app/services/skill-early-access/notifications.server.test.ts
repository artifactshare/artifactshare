import { afterEach, describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import {
  decisionEmail,
  postSubmissionToSlack,
  sendDecisionEmail,
} from './notifications.server'
import type { DecisionNotice } from './requests.server'

const ORIGIN = 'https://artifactshare.example'

const summary = {
  requestId: 'req1',
  workspaceName: 'Acme <!channel> & Co',
  plan: 'team',
  memberCount: 32,
  useCases: ['tech-docs', 'reports'] as const,
  pendingCount: 4,
}

describe('submission Slack message', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('posts the escaped workspace, plan, count, use cases and ops link', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok'))
    vi.stubGlobal('fetch', fetchMock)
    await postSubmissionToSlack('https://hooks.example/x', summary, ORIGIN)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://hooks.example/x')
    const { text } = JSON.parse(String(init.body)) as { text: string }
    expect(text).toContain('Acme &lt;!channel&gt; &amp; Co ・ Team ・ 32 人')
    expect(text).toContain('確認待ち 4 件')
    expect(text).toContain('使い道: 技術文書・振り返り、社内レポート')
    expect(text).toContain(
      `<${ORIGIN}/ops/skills-early-access?id=req1|運営画面で確認する>`,
    )
    expect(text).not.toContain('@')
  })

  test('does nothing without a webhook and survives a failed post', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('down'))
    vi.stubGlobal('fetch', fetchMock)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await postSubmissionToSlack(undefined, summary, ORIGIN)
    expect(fetchMock).not.toHaveBeenCalled()
    await expect(
      postSubmissionToSlack('https://hooks.example/x', summary, ORIGIN),
    ).resolves.toBeUndefined()
    error.mockRestore()
  })
})

const approved: DecisionNotice = {
  status: 'approved',
  workspaceName: 'Sample Inc',
  applicantName: 'Sato Ichiro',
  applicantEmail: 'sato@example.com',
  applicantLocale: 'ja',
  decidedAt: '2026-12-13T03:00:00.000Z',
  declineReason: null,
}

describe('decision email', () => {
  test('approval in Japanese names the absolute date and why it was sent', () => {
    const mail = decisionEmail(approved, ORIGIN)
    expect(mail.subject).toBe('Sample Incでスキルを使えるようになりました')
    expect(mail.text).toContain('2026年12月13日から')
    expect(mail.text).toContain(`${ORIGIN}/settings/workspace-skills`)
    expect(mail.text).toContain(
      'Artifact Share でスキルの先行利用を申し込んだ方にお送りしています。',
    )
  })

  test('decline in English gives the reason, the reapply date and support', () => {
    const mail = decisionEmail(
      {
        ...approved,
        status: 'declined',
        applicantLocale: 'en-US',
        declineReason: 'We start with teams that\nalready write with AI.',
      },
      ORIGIN,
    )
    expect(mail.subject).toBe('About your early access application for skills')
    expect(mail.text).toContain(
      'Reason: We start with teams that already write with AI.',
    )
    expect(mail.text).toContain('from December 20, 2026')
    expect(mail.text).toContain(`${ORIGIN}/skills/early-access`)
    expect(mail.text).toContain('support@artifactshare.com')
    expect(mail.text).toContain('You are receiving this because')
  })

  test('sends from noreply and reports the outcome', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    await expect(
      sendDecisionEmail({ send } as unknown as SendEmail, approved, ORIGIN),
    ).resolves.toBe('sent')
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'sato@example.com',
        from: expect.stringMatching(/^noreply@/),
      }),
    )
    await expect(sendDecisionEmail(undefined, approved, ORIGIN)).resolves.toBe(
      'skipped',
    )
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    send.mockRejectedValueOnce(new Error('no'))
    await expect(
      sendDecisionEmail({ send } as unknown as SendEmail, approved, ORIGIN),
    ).resolves.toBe('failed')
    error.mockRestore()
  })
})
