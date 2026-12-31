import type { Locale } from '~/i18n/messages'
import { guideCopy, type GuideSlug } from './guides'

type GuidesHubEntry = { path: string; title: string; body: string }
type GuidesHubGroupId = 'files' | 'sharing' | 'ai' | 'team'
type GuidesHubGroup = {
  id: GuidesHubGroupId
  title: string
  entries: GuidesHubEntry[]
}
type GuidesHubContent = {
  title: string
  lead: string
  description: string
  start: { title: string; entries: GuidesHubEntry[] }
  groups: GuidesHubGroup[]
}

const COPY = {
  en: {
    title: 'Guides',
    lead: 'New here? Start with these three. You can read every guide without signing in.',
    description:
      'Guides to Artifact Share: what the service does, how each feature works, how to get started, and the detailed reference.',
    start: 'Get started',
    startPage: {
      path: '/start',
      title: 'Getting started',
      body: 'Choose how to post your first file.',
    },
    connectPage: {
      path: '/connect',
      title: 'Connect AI tools',
      body: 'Choose the AI you use and follow its steps.',
    },
    groups: {
      files: 'Post and organize',
      sharing: 'Share and discuss',
      ai: 'Work with AI',
      team: 'Teams and admin',
    },
    cli: {
      path: '/guides/cli',
      title: 'CLI reference',
      body: 'Every command and option of the artifactshare CLI.',
    },
  },
  ja: {
    title: 'ガイド',
    lead: '初めての方は、次の 3 つからどうぞ。どのガイドもログインせずに読めます。',
    description:
      'Artifact Share のガイドです。サービスの概要、機能ごとの使い方、始め方、詳しい仕様をまとめています。',
    start: 'はじめる',
    startPage: {
      path: '/start',
      title: '始め方',
      body: '最初のファイルを投稿する方法を選びます。',
    },
    connectPage: {
      path: '/connect',
      title: 'AI の接続手順',
      body: '使っている AI を選んで、手順どおりに接続します。',
    },
    groups: {
      files: '投稿する・整理する',
      sharing: '共有する・話し合う',
      ai: 'AI で使う',
      team: 'チームで使う・管理する',
    },
    cli: {
      path: '/guides/cli',
      title: 'CLI リファレンス',
      body: 'artifactshare CLI のすべてのコマンドとオプションを確かめられます。',
    },
  },
} satisfies Record<Locale, unknown>

const GROUPS: { id: GuidesHubGroupId; slugs: GuideSlug[] }[] = [
  {
    id: 'files',
    slugs: [
      'post-files',
      'update-files',
      'organize-files',
      'search',
      'meetings',
    ],
  },
  { id: 'sharing', slugs: ['who-can-view', 'link-sharing', 'comments'] },
  { id: 'ai', slugs: ['ai', 'bots'] },
  {
    id: 'team',
    slugs: ['team', 'workspace-owner', 'workspace-admin', 'security', 'notion'],
  },
]

function guideEntry(slug: GuideSlug, locale: Locale): GuidesHubEntry {
  const { title, card } = guideCopy(slug, locale)
  return { path: `/guides/${slug}`, title, body: card }
}

export function guidesHubContent(locale: Locale): GuidesHubContent {
  const copy = COPY[locale]
  return {
    title: copy.title,
    lead: copy.lead,
    description: copy.description,
    start: {
      title: copy.start,
      entries: [
        guideEntry('what-is-artifact-share', locale),
        copy.startPage,
        copy.connectPage,
      ],
    },
    groups: GROUPS.map(({ id, slugs }) => ({
      id,
      title: copy.groups[id],
      entries: [
        ...slugs.map((slug) => guideEntry(slug, locale)),
        ...(id === 'ai' ? [copy.cli] : []),
      ],
    })),
  }
}
