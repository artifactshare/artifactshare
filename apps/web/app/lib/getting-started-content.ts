import type { Locale } from '~/i18n/messages'

const GETTING_STARTED_COPY = {
  en: {
    eyebrow: 'Get started',
    heading: 'Share a file and get a share link',
    lead: 'Share from your browser, the CLI, or an AI chat. The Free plan requires no credit card.',
    web: {
      title: 'Upload from your browser',
      body: 'Choose an HTML, Markdown, PDF, or MP4 file, or a site folder, in your browser. If you’re signed out, sign in and you’ll continue to the upload dialog.',
      cta: 'Open upload',
    },
    cli: {
      title: 'Share with the CLI',
      body: 'Use the CLI with Codex, Claude Code, Antigravity, or Grok Build to share local files, folders, and multi-file sites.',
      cta: 'Set up the CLI',
    },
    mcp: {
      title: 'Share from chat',
      body: 'Share a single HTML or Markdown file from a chat in Claude, ChatGPT, Gemini for business, Antigravity, or Grok Build.',
      cta: 'Connect your AI',
    },
    note: 'You don’t need a project to share your first file. You can use one later to organize your files.',
  },
  ja: {
    eyebrow: 'Artifact Share を始める',
    heading: 'ファイルを共有して、共有リンクを受け取る',
    lead: 'ブラウザ、CLI、AI のチャットのどれからでも投稿できます。Free プランなら、クレジットカードなしで始められます。',
    web: {
      title: 'ブラウザからアップロード',
      body: 'ブラウザで HTML、Markdown、PDF、MP4 のファイルか、サイトのフォルダを選びます。ログインしていないときは、ログインするとアップロードの画面に進みます。',
      cta: 'アップロードを開く',
    },
    cli: {
      title: 'CLI で投稿',
      body: 'Codex、Claude Code、Antigravity、Grok Build から、手元のファイルやフォルダ、サイト全体を共有できます。',
      cta: 'CLI をセットアップ',
    },
    mcp: {
      title: 'チャットから投稿',
      body: 'Claude、ChatGPT、Gemini for business、Antigravity、Grok Build のチャットから、HTML や Markdown のファイルを 1 つずつ投稿できます。',
      cta: 'AI を接続',
    },
    note: '最初のファイルを共有するのに、プロジェクトは要りません。ファイルが増えたら、プロジェクトにまとめて整理できます。',
  },
} as const satisfies Record<
  Locale,
  {
    eyebrow: string
    heading: string
    lead: string
    web: { title: string; body: string; cta: string }
    cli: { title: string; body: string; cta: string }
    mcp: { title: string; body: string; cta: string }
    note: string
  }
>

export type GettingStartedCopy = (typeof GETTING_STARTED_COPY)[Locale]

export function gettingStartedCopy(locale: Locale): GettingStartedCopy {
  return GETTING_STARTED_COPY[locale]
}
