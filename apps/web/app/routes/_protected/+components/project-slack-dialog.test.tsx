import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown }))

vi.mock('react-router', () => ({
  useFetcher: () => ({
    state: 'idle',
    data: state.data,
    load: vi.fn(),
    submit: vi.fn(),
  }),
}))
vi.mock('sonner', () => ({ toast: vi.fn() }))
vi.mock('@artifactshare/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogDescription: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogFooter: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogHeader: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogTitle: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

import { LocaleProvider } from '~/hooks/use-t'
import { ProjectSlackDialog } from './project-slack-dialog'

const render = () =>
  renderToStaticMarkup(
    createElement(LocaleProvider, {
      locale: 'ja',
      children: createElement(ProjectSlackDialog, {
        open: true,
        onOpenChange: vi.fn(),
        projectId: 'proj1',
      }),
    }),
  )

beforeEach(() => {
  state.data = null
})

describe('ProjectSlackDialog', () => {
  test('loading state says so in visible words', () => {
    expect(render()).toMatch(
      /<output[^>]*>.*設定を読み込んでいます…<\/output>/s,
    )
  })

  test('unconfigured state links to the Slack install route', () => {
    state.data = { current: null }
    const html = render()
    expect(html).toContain('Slack でチャンネルを選ぶ')
    expect(html).toContain('href="/projects/proj1/slack/install"')
  })

  test('configured state shows channel, active badge, and clear link', () => {
    state.data = {
      current: {
        channelName: 'general',
        teamName: 'Workspace',
        updatedBy: 'User',
        updatedAt: '2026-07-29T00:00:00Z',
      },
      channels: [],
      missingScope: false,
    }
    const html = render()
    expect(html).toContain('#general')
    expect(html).toContain('通知中')
    expect(html).toContain('通知を解除')
    expect(html).toContain('Workspace')
    expect(html).toMatch(
      /<a[^>]*href="\/projects\/proj1\/slack\/install"[^>]*>チャンネルを変更<\/a>/,
    )
  })
})
