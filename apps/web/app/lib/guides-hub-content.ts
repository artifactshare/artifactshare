import type { Locale } from '~/i18n/messages'

type GuidesHubEntry = { path: string; title: string; body: string }
type GuidesHubGroup = {
  id: string
  title: string
  entries: GuidesHubEntry[]
}
export type GuidesHubContent = {
  title: string
  lead: string
  description: string
  groups: GuidesHubGroup[]
}

const CONTENT: Record<Locale, GuidesHubContent> = {
  en: {
    title: 'Guides',
    lead: 'Pick what you want to do. Each guide covers one task from start to finish.',
    description:
      'Artifact Share guides grouped by task: getting started, sharing, finding files, and running a workspace.',
    groups: [
      {
        id: 'start',
        title: 'Get started',
        entries: [
          {
            path: '/start',
            title: 'Getting started',
            body: 'Share from the Web, the CLI, or MCP. The Free plan needs no credit card.',
          },
          {
            path: '/connect',
            title: 'Connect your AI tool',
            body: 'Use the CLI from Claude Code, Codex, or Antigravity, or connect Claude, ChatGPT, and other AI chats with MCP.',
          },
          {
            path: '/guides/cli',
            title: 'CLI reference',
            body: 'Every command and option of the artifactshare CLI.',
          },
        ],
      },
      {
        id: 'share',
        title: 'Share',
        entries: [
          {
            path: '/guides/link-sharing',
            title: 'Link sharing',
            body: 'Who can open a link, when it expires, and what each plan allows.',
          },
          {
            path: '/share-with-ai',
            title: 'AI integrations',
            body: 'Turn AI-made HTML into links, from the CLI or remote MCP.',
          },
          {
            path: '/guides/private-mobile-design-handoff',
            title: 'Private mobile design handoff',
            body: 'Share a mobile design document privately from an agent, then continue on a PC.',
          },
        ],
      },
      {
        id: 'find',
        title: 'Find and automate',
        entries: [
          {
            path: '/guides/search',
            title: 'Search',
            body: 'Filter by owner, project, and period, and see which files appear.',
          },
          {
            path: '/guides/bots',
            title: 'Bots and project roles',
            body: 'How project roles are decided, and how bots are added, owned, and stopped.',
          },
        ],
      },
      {
        id: 'run',
        title: 'Run a workspace',
        entries: [
          {
            path: '/guides/workspace-owner',
            title: 'Workspace owner',
            body: 'Responsibilities, and the procedures only an owner can take.',
          },
          {
            path: '/guides/workspace-admin',
            title: 'Workspace admin',
            body: 'Day-to-day member management, and what to ask the owner for.',
          },
        ],
      },
    ],
  },
  ja: {
    title: 'ガイド',
    lead: 'やりたいことから選んでください。1つのガイドで1つの作業を最後まで説明します。',
    description:
      'Artifact Share のガイドを、はじめ方・共有・検索と自動化・ワークスペースの運営に分けて紹介します。',
    groups: [
      {
        id: 'start',
        title: 'はじめる',
        entries: [
          {
            path: '/start',
            title: 'はじめ方',
            body: 'Web、CLI、MCP のどれからでも投稿できます。Free プランはカード不要です。',
          },
          {
            path: '/connect',
            title: 'AI ツールにつなぐ',
            body: 'Claude Code、Codex、Antigravity で CLI を使う方法と、Claude や ChatGPT などのチャットに MCP で接続する方法。',
          },
          {
            path: '/guides/cli',
            title: 'CLI リファレンス',
            body: 'artifactshare CLI のすべてのコマンドとオプション。',
          },
        ],
      },
      {
        id: 'share',
        title: '共有する',
        entries: [
          {
            path: '/guides/link-sharing',
            title: 'リンク共有',
            body: 'リンクを開ける人、期限、プランごとにできること。',
          },
          {
            path: '/share-with-ai',
            title: 'AI 連携',
            body: 'AI が作った HTML を、CLI やリモート MCP からリンクにする方法。',
          },
          {
            path: '/guides/private-mobile-design-handoff',
            title: 'スマホの設計書を非公開で PC に渡す',
            body: 'スマホのエージェントから設計書を非公開で共有し、PC で続ける手順。',
          },
        ],
      },
      {
        id: 'find',
        title: '探す・自動化する',
        entries: [
          {
            path: '/guides/search',
            title: '検索',
            body: '所有者・プロジェクト・期間での絞り込みと、検索対象。',
          },
          {
            path: '/guides/bots',
            title: 'bot とプロジェクトのロール',
            body: 'プロジェクトのロールの決まり方と、bot の追加・責任者・停止。',
          },
        ],
      },
      {
        id: 'run',
        title: 'ワークスペースを運営する',
        entries: [
          {
            path: '/guides/workspace-owner',
            title: 'ワークスペースオーナー',
            body: 'オーナーの責任と、オーナーだけが行える手続き。',
          },
          {
            path: '/guides/workspace-admin',
            title: 'ワークスペース管理者',
            body: '日常のメンバー管理と、オーナーに依頼する手続き。',
          },
        ],
      },
    ],
  },
}

export function guidesHubContent(locale: Locale): GuidesHubContent {
  return CONTENT[locale]
}
