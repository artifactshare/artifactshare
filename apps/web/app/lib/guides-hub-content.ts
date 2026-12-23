import type { Locale } from '~/i18n/messages'
import { GUIDES, guideCopy, type GuideGroup, type GuideSlug } from './guides'

export type GuidesHubEntry = { path: string; title: string; body: string }
type GuidesHubGroup = {
  id: string
  title: string
  entries: GuidesHubEntry[]
}
type GuidesHubContent = {
  title: string
  lead: string
  description: string
  intro: GuidesHubEntry
  groups: GuidesHubGroup[]
}

const COPY = {
  en: {
    title: 'Guides',
    lead: 'See what Artifact Share can do, who can view your files, and how to start. You can read every guide without signing in.',
    description:
      'Guides to Artifact Share: what the service does, how each feature works, how to get started, and the detailed reference.',
    features: 'Guides by feature',
    start: {
      title: 'Get started',
      entries: [
        {
          path: '/start',
          title: 'Getting started',
          body: 'Share from the Web, the CLI, or MCP. The Free plan needs no credit card.',
        },
        {
          path: '/connect',
          title: 'Connect AI tools',
          body: 'Use the CLI from Claude Code, Codex, or Antigravity, or connect Claude, ChatGPT, and other AI chats with MCP.',
        },
        {
          path: '/share-with-ai',
          title: 'AI integrations',
          body: 'Turn AI-made HTML into links, from the CLI or remote MCP.',
        },
      ],
    },
    reference: 'Reference',
    cli: {
      path: '/guides/cli',
      title: 'CLI reference',
      body: 'Every command and option of the artifactshare CLI.',
    },
  },
  ja: {
    title: 'ガイド',
    lead: 'Artifact Share でできること、ファイルを見られる人、始め方がわかります。どのガイドもログインせずに読めます。',
    description:
      'Artifact Share のガイドです。サービスの概要、機能ごとの使い方、始め方、詳しい仕様をまとめています。',
    features: '機能ごとのガイド',
    start: {
      title: '始める',
      entries: [
        {
          path: '/start',
          title: '始め方',
          body: 'Web、CLI、MCP のどれからでも投稿できます。Free プランはカード不要です。',
        },
        {
          path: '/connect',
          title: 'AI の接続手順',
          body: 'Claude Code、Codex、Antigravity では CLI を、Claude や ChatGPT などのチャットでは MCP を使って接続します。',
        },
        {
          path: '/share-with-ai',
          title: 'AI 連携',
          body: 'AI が作った HTML を、CLI やリモート MCP からリンクにできます。',
        },
      ],
    },
    reference: '詳しい仕様',
    cli: {
      path: '/guides/cli',
      title: 'CLI リファレンス',
      body: 'artifactshare CLI のすべてのコマンドとオプションを確かめられます。',
    },
  },
} satisfies Record<Locale, unknown>

function guideEntry(slug: GuideSlug, locale: Locale): GuidesHubEntry {
  const { title, card } = guideCopy(slug, locale)
  return { path: `/guides/${slug}`, title, body: card }
}

function guideEntries(group: GuideGroup, locale: Locale): GuidesHubEntry[] {
  return GUIDES.filter((guide) => guide.group === group).map(({ slug }) =>
    guideEntry(slug, locale),
  )
}

export function guidesHubContent(locale: Locale): GuidesHubContent {
  const copy = COPY[locale]
  return {
    title: copy.title,
    lead: copy.lead,
    description: copy.description,
    intro: guideEntry('what-is-artifact-share', locale),
    groups: [
      {
        id: 'features',
        title: copy.features,
        entries: guideEntries('feature', locale),
      },
      { id: 'start', ...copy.start },
      {
        id: 'reference',
        title: copy.reference,
        entries: [copy.cli, ...guideEntries('reference', locale)],
      },
    ],
  }
}
