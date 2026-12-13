import { LocaleProvider } from '~/hooks/use-t'
import type { ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))
const language = vi.hoisted(() => ({ locale: 'ja' as 'ja' | 'en' }))

import ActivityPage from './activity'
import { t } from '~/lib/i18n'
import type { AuditEventsPageResult } from '~/lib/team-management'

const TestActivityPage = ActivityPage as ComponentType<{
  loaderData: AuditEventsPageResult
}>

afterEach(() => {
  vi.useRealTimers()
})

describe('access request activity rows', () => {
  test('shows request correlation, snapshots, scope, and system attribution', () => {
    const html = renderActivity({
      events: [
        event('access_request.created', {
          actor: user('requester', 'Requester', 'requester@example.com'),
        }),
        event('access_request.email.succeeded'),
        event('access_request.approved', {
          actor: user('owner', 'Owner', 'owner@example.com'),
          detail: { resolutionScope: 'project' },
        }),
      ],
      total: 3,
      page: 1,
    })

    expect(html).toContain(
      t('ja', 'team.activity.action.access_request.created'),
    )
    expect(html).toContain(
      t('ja', 'team.activity.action.access_request.email.succeeded'),
    )
    expect(html).toContain(
      t('ja', 'team.activity.action.access_request.approved'),
    )
    expect(html).toContain(
      t('ja', 'team.activity.accessRequest.id', { id: 'req_demo' }),
    )
    expect(html).toContain('Long roadmap.html')
    expect(html).toContain('Requester (requester@example.com)')
    expect(html).toContain('Owner · owner@example.com')
    expect(html).toContain(t('ja', 'team.activity.accessRequest.scope.project'))
    expect(html).toContain(t('ja', 'team.activity.system'))
  })

  test('labels a failed delivery without relabeling unrelated null actors', () => {
    const html = renderActivity({
      events: [
        event('access_request.slack.failed'),
        {
          ...event('artifact.delete'),
          id: 'legacy',
          actor: null,
          detail: { name: 'Deleted artifact.html' },
        },
      ],
      total: 2,
      page: 1,
    })

    expect(html).toContain(
      t('ja', 'team.activity.action.access_request.slack.failed'),
    )
    expect(html.split(t('ja', 'team.activity.system')).length - 1).toBe(3)
    expect(html).toContain('Deleted artifact.html')
    expect(html).toContain('—')
  })
})

function renderActivity(loaderData: AuditEventsPageResult): string {
  return renderToStaticMarkup(
    <LocaleProvider locale={language.locale}>
      <MemoryRouter>
        <TestActivityPage loaderData={loaderData} />
      </MemoryRouter>
    </LocaleProvider>,
  )
}

function event(
  action: string,
  overrides: Partial<AuditEventsPageResult['events'][number]> = {},
): AuditEventsPageResult['events'][number] {
  const { detail, ...rest } = overrides
  return {
    id: `${action}-id`,
    action,
    createdAt: '2026-09-01T00:00:00.000Z',
    actor: null,
    subject: null,
    detail: {
      accessRequestId: 'req_demo_7n4x2k9p',
      artifactId: 'artifact',
      artifactTitle: 'Long roadmap.html',
      projectId: 'project',
      projectName: 'Planning',
      requesterId: 'requester',
      requesterName: 'Requester',
      requesterEmail: 'requester@example.com',
      handlerId: 'owner',
      handlerName: 'Owner',
      handlerEmail: 'owner@example.com',
      recipientEmail: 'owner@example.com',
      ...detail,
    },
    ...rest,
  }
}

function user(id: string, name: string, email: string) {
  return { id, name, email, image: null, kind: 'human' as const }
}

test('renders publisher assignment with its artifact, target client, actor and timestamp', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-01T01:00:00.000Z'))
  const html = renderActivity({
    events: [
      event('artifact.publisher_adopted', {
        actor: user('owner1', 'Owner', 'owner@example.test'),
        subject: null,
        detail: {
          artifactId: 'abc123def4',
          artifactTitle: 'Weekly dashboard',
          publisherClientId: 'client1',
          publisherClientName: 'Reports',
          previousPublisherClientId: 'client2',
          previousPublisherClientName: 'Previous reports',
        },
      }),
    ],
    total: 1,
    page: 1,
  })
  expect(html).toContain(
    t('ja', 'team.activity.action.artifact.publisher_adopted'),
  )
  expect(html).toContain('Weekly dashboard · Previous reports → Reports')
  expect(html).toContain('>Owner</span>')
  expect(html).toContain('1 時間前')
  expect(html).not.toContain('artifact.publisher_adopted</')
})

test.each([null, 'client2'])(
  'renders older assignment events with id fallbacks (%s)',
  (previousPublisherClientId) => {
    const html = renderActivity({
      events: [
        event('artifact.publisher_adopted', {
          subject: null,
          detail: {
            artifactTitle: null,
            artifactId: 'abc123def4',
            publisherClientId: 'client1',
            previousPublisherClientId,
          },
        }),
      ],
      total: 1,
      page: 1,
    })
    expect(html).toContain(
      `abc123def4 · ${previousPublisherClientId ?? '—'} → client1`,
    )
  },
)

test.each(['en', 'ja'] as const)(
  'bot destination activity is localized with a snapshot fallback: %s',
  (locale) => {
    language.locale = locale
    try {
      const html = renderActivity({
        events: [
          event('bot.destinations.update', {
            detail: { name: 'Reporting bot' },
            subject: null,
          }),
        ],
        total: 1,
        page: 1,
      })
      expect(html).toContain(
        t(locale, 'team.activity.action.bot.destinations.update'),
      )
      expect(html).toContain('Reporting bot')
      expect(html).toContain('bot-badge')
      expect(html).not.toContain('bot.destinations.update')
    } finally {
      language.locale = 'ja'
    }
  },
)

test.each([
  'cli.refresh_credential.issue',
  'cli.refresh_credential.rotate',
  'cli.refresh_credential.use_legacy',
] as const)(
  'names the %s event and its CLI session in words, not by its key',
  (action) => {
    const html = renderActivity({ events: [event(action)], total: 1, page: 1 })
    expect(html).toContain(t('ja', `team.activity.action.${action}`))
    expect(html).not.toContain(`${action}<`)
    expect(html).toContain(`>${t('ja', 'team.tokens.cli.session')}<`)
  },
)

test.each([
  {
    locale: 'en',
    lines: [
      'minutes · v3 · From GitHub',
      'minutes · v4 · Restored v1',
      'my-minutes · v1 · Copied from “minutes”',
      'minutes · Default for “Reports”',
      'minutes · Workspace default',
      'minutes · Specific → Company',
    ],
  },
  {
    locale: 'ja',
    lines: [
      'minutes · v3 · GitHub から',
      'minutes · v4 · v1 に戻した',
      'my-minutes · v1 · 「minutes」から複製',
      'minutes · 「Reports」の既定',
      'minutes · ワークスペースの既定',
      'minutes · 個別共有 → 社内全員',
    ],
  },
] as const)(
  'names each skill change in words: $locale',
  ({ locale, lines }) => {
    language.locale = locale
    try {
      const html = renderActivity({
        events: [
          event('skill.version.publish', {
            detail: { name: 'minutes', skillVersion: 3, skillSource: 'github' },
          }),
          event('skill.version.publish', {
            detail: {
              name: 'minutes',
              skillVersion: 4,
              skillSource: 'restore',
              restoredFrom: 1,
            },
          }),
          event('skill.version.publish', {
            detail: {
              name: 'my-minutes',
              skillVersion: 1,
              skillSource: 'copy',
              copiedFromName: 'minutes',
            },
          }),
          event('skill.default.set', {
            detail: {
              name: 'minutes',
              defaultLevel: 'project',
              projectName: 'Reports',
            },
          }),
          event('skill.default.clear', {
            detail: { name: 'minutes', defaultLevel: 'workspace' },
          }),
          event('skill.visibility.change', {
            detail: { name: 'minutes', from: 'private', to: 'workspace' },
          }),
        ],
        total: 6,
        page: 1,
      })
      for (const action of [
        'skill.version.publish',
        'skill.default.set',
        'skill.default.clear',
        'skill.visibility.change',
      ] as const) {
        expect(html).toContain(t(locale, `team.activity.action.${action}`))
        expect(html).not.toContain(`${action}<`)
      }
      for (const line of lines) expect(html).toContain(`>${line}<`)
    } finally {
      language.locale = 'ja'
    }
  },
)

test.each(['en', 'ja'] as const)(
  'names the skill and the person for a maintainer change: %s',
  (locale) => {
    language.locale = locale
    try {
      const html = renderActivity({
        events: [
          event('skill.maintainer.add', {
            subject: user('sato', 'Sato', 'sato@example.com'),
            detail: { name: 'minutes' },
          }),
          event('skill.maintainer.remove', {
            subject: user('sato', 'Sato', 'sato@example.com'),
            detail: { name: 'minutes' },
          }),
        ],
        total: 2,
        page: 1,
      })
      for (const action of [
        'skill.maintainer.add',
        'skill.maintainer.remove',
      ] as const) {
        expect(html).toContain(t(locale, `team.activity.action.${action}`))
        expect(html).not.toContain(`${action}<`)
      }
      expect(html).toContain('>minutes · Sato<')
    } finally {
      language.locale = 'ja'
    }
  },
)

test.each(['en', 'ja'] as const)(
  'names the skill, the previous owner, the new owner, and whether the previous owner stayed: %s',
  (locale) => {
    language.locale = locale
    try {
      const html = renderActivity({
        events: [
          event('skill.owner.transfer', {
            subject: user('bot1', 'Report bot', 'bot1@bots.example'),
            detail: {
              name: 'minutes',
              from: 'sato@example.com',
              fromName: 'Sato',
              to: 'bot1@bots.example',
              keptPrevious: true,
            },
          }),
        ],
        total: 1,
        page: 1,
      })
      expect(html).toContain(
        t(locale, 'team.activity.action.skill.owner.transfer'),
      )
      expect(html).not.toContain('skill.owner.transfer<')
      expect(html).toContain(
        `>minutes · ${t(locale, 'team.activity.skill.keptPrevious')} · Sato → Report bot<`,
      )
    } finally {
      language.locale = 'ja'
    }
  },
)
