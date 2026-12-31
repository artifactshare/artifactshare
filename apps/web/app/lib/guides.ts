import type { Locale } from '~/i18n/messages'
import { withLang } from './connect-link'

export type GuideGroup = 'intro' | 'feature' | 'reference'

type GuideEntry<Slug extends string> = {
  slug: Slug
  group: GuideGroup
  verifiedDate: string
  next: NoInfer<Slug>
}

type GuideCopy = { title: string; description: string; card: string }

function defineGuides<Slug extends string>(
  guides: readonly GuideEntry<Slug>[],
) {
  return guides
}

export const GUIDES = defineGuides([
  {
    slug: 'what-is-artifact-share',
    group: 'intro',
    verifiedDate: '2026-12-31',
    next: 'post-files',
  },
  {
    slug: 'post-files',
    group: 'feature',
    verifiedDate: '2026-12-31',
    next: 'who-can-view',
  },
  {
    slug: 'update-files',
    group: 'feature',
    verifiedDate: '2026-12-31',
    next: 'comments',
  },
  {
    slug: 'who-can-view',
    group: 'feature',
    verifiedDate: '2026-12-31',
    next: 'update-files',
  },
  {
    slug: 'comments',
    group: 'feature',
    verifiedDate: '2026-12-24',
    next: 'organize-files',
  },
  {
    slug: 'organize-files',
    group: 'feature',
    verifiedDate: '2026-12-31',
    next: 'ai',
  },
  {
    slug: 'ai',
    group: 'feature',
    verifiedDate: '2026-12-24',
    next: 'team',
  },
  {
    slug: 'meetings',
    group: 'feature',
    verifiedDate: '2026-12-31',
    next: 'team',
  },
  {
    slug: 'team',
    group: 'feature',
    verifiedDate: '2026-12-31',
    next: 'security',
  },
  {
    slug: 'security',
    group: 'feature',
    verifiedDate: '2026-12-24',
    next: 'link-sharing',
  },
  {
    slug: 'notion',
    group: 'reference',
    verifiedDate: '2026-12-31',
    next: 'post-files',
  },
  {
    slug: 'link-sharing',
    group: 'reference',
    verifiedDate: '2026-12-24',
    next: 'bots',
  },
  {
    slug: 'search',
    group: 'reference',
    verifiedDate: '2026-12-24',
    next: 'organize-files',
  },
  {
    slug: 'bots',
    group: 'reference',
    verifiedDate: '2026-12-31',
    next: 'workspace-owner',
  },
  {
    slug: 'workspace-owner',
    group: 'reference',
    verifiedDate: '2026-12-24',
    next: 'workspace-admin',
  },
  {
    slug: 'workspace-admin',
    group: 'reference',
    verifiedDate: '2026-12-24',
    next: 'search',
  },
])

export type Guide = (typeof GUIDES)[number]
export type GuideSlug = Guide['slug']

const COPY: Record<Locale, Record<GuideSlug, GuideCopy>> = {
  en: {
    'what-is-artifact-share': {
      title: 'What is Artifact Share',
      description:
        'Artifact Share is a service for sharing HTML files safely within your company. This guide covers what it can do, what it cannot do, and how to start.',
      card: 'See what the service can and cannot do.',
    },
    'post-files': {
      title: 'Post files',
      description:
        'How to post HTML, Markdown, PDF, MP4 video, and static sites from the browser, the CLI, or an AI tool, and get a share link back.',
      card: 'Post from the browser, the CLI, or an AI tool, and get a share link back.',
    },
    'update-files': {
      title: 'Update files and keep history',
      description:
        'How to update a file to its next version at the same URL, open earlier versions, and decide how many versions to keep.',
      card: 'Update a file at the same URL and open its earlier versions.',
    },
    'who-can-view': {
      title: 'Choose who can view',
      description:
        'How to choose who can view a file: only you, specific people, project members, everyone in your company, or anyone with the link.',
      card: 'Keep a file to yourself, open it to your company, or share it with people outside.',
    },
    comments: {
      title: 'Discuss in comments',
      description:
        'How to comment on a specific part of a file, reply, and resolve a comment once it is dealt with.',
      card: 'Comment on a specific part of a file and reply right there.',
    },
    'organize-files': {
      title: 'Organize and find files',
      description:
        'How to group files into projects, follow the projects you care about, and find a file again with search.',
      card: 'Group files into projects and find them again with search.',
    },
    ai: {
      title: 'What AI can do',
      description:
        'What you can instruct an AI tool to do: post and update files, and read and answer comments. Also covers when to use the CLI and when to use MCP.',
      card: 'Post, update, and answer comments by giving instructions to an AI tool.',
    },
    meetings: {
      title: 'Record meetings and write minutes',
      description:
        'Artifact Share Meetings is a desktop app that records meetings and transcribes them on your computer. This guide covers what it does, how to start, the Google Calendar connection, and your data.',
      card: 'Record a meeting with the Artifact Share Meetings desktop app, then share the minutes with your team.',
    },
    team: {
      title: 'Use it as a team',
      description:
        'What to set up when a team uses Artifact Share: owners and admins, project members, and the Slack integration.',
      card: 'Set up admins, project members, and Slack for your team.',
    },
    security: {
      title: 'Security and data',
      description:
        'How Artifact Share checks who can open a file, isolates the HTML people post, and stores and deletes data.',
      card: 'Check who can open your files and how your data is handled.',
    },
    notion: {
      title: 'Can it do what you do in Notion?',
      description:
        'Common tasks in Notion and the matching features in Artifact Share, with what it cannot do or does differently.',
      card: 'Compare your Notion tasks with Artifact Share, one by one.',
    },
    'link-sharing': {
      title: 'Link sharing details',
      description:
        'How link sharing works, how expiration is managed, and how to use it on the web, CLI, and MCP across Free, Plus, and Team.',
      card: 'Who can open a link, when it expires, and what each plan allows.',
    },
    search: {
      title: 'Search details',
      description:
        'How to open search, filter by owner, project, and period, use suggestions, and understand which files appear.',
      card: 'Filter by owner, project, and period, and see which files appear.',
    },
    bots: {
      title: 'Bots and project roles',
      description:
        'How a project role is decided, how to add a bot to a project, and how bots are created, owned, and stopped.',
      card: 'How project roles are decided, and how bots are added, owned, and stopped.',
    },
    'workspace-owner': {
      title: 'What an owner does',
      description:
        'What a workspace owner is responsible for, and the procedures only an owner can take, such as billing and appointing admins.',
      card: 'Billing, appointing admins, and the other procedures only an owner can take.',
    },
    'workspace-admin': {
      title: 'What an admin does',
      description:
        'How a workspace admin manages members and settings day to day, and which procedures to hand to the owner.',
      card: 'Day-to-day member management, and what to hand to the owner.',
    },
  },
  ja: {
    'what-is-artifact-share': {
      title: 'Artifact Share とは',
      description:
        'Artifact Share は、HTML ファイルを社内で安全に共有できるサービスです。できること、できないこと、使い始めるまでの流れをまとめています。',
      card: 'サービスの概要と、できること、できないことがわかります。',
    },
    'post-files': {
      title: 'ファイルを投稿する',
      description:
        'HTML、Markdown、PDF、MP4 動画、静的サイトを、ブラウザ、CLI、AI から投稿し、共有リンクを受け取る方法を説明します。',
      card: 'ブラウザ、CLI、AI のどれからでも投稿でき、共有リンクを受け取れます。',
    },
    'update-files': {
      title: '更新して履歴を残す',
      description:
        'ファイルを同じ URL のまま更新する方法と、前のバージョンの開き方、残すバージョン数の決め方を説明します。',
      card: '同じ URL のまま更新でき、前のバージョンも開けます。',
    },
    'who-can-view': {
      title: '見せる相手を決める',
      description:
        '自分だけ、個別共有、プロジェクトのメンバー、社内全員、リンクを知っている全員から、ファイルの共有範囲を選ぶ方法を説明します。',
      card: '自分だけ、社内全員、社外の人など、見せる相手をファイルごとに選べます。',
    },
    comments: {
      title: 'コメントでやりとりする',
      description:
        'ファイルの気になる箇所にコメントを付け、返信し、対応が終わったら解決済みにするまでの流れを説明します。',
      card: '気になる箇所を選んでコメントし、その場で返信できます。',
    },
    'organize-files': {
      title: '整理して探す',
      description:
        'ファイルをプロジェクトにまとめる方法、プロジェクトのフォロー、検索でファイルを見つける方法を説明します。',
      card: 'プロジェクトにまとめておけば、あとから検索で見つけられます。',
    },
    ai: {
      title: 'AI でできること',
      description:
        'ファイルの投稿と更新、コメントの確認と返信を AI に指示する方法と、CLI と MCP の使い分けを説明します。',
      card: '投稿、更新、コメントへの返信を、AI への指示で進められます。',
    },
    meetings: {
      title: '会議を録音して議事録にする',
      description:
        '会議を録音し、PC の中で文字起こしするアプリ Artifact Share Meetings について、できること、始め方、Google カレンダーとの接続、データの扱いを説明します。',
      card: 'PC のアプリ Artifact Share Meetings で会議を録音し、議事録をチームに共有できます。',
    },
    team: {
      title: 'チームで使う',
      description:
        'オーナーと管理者、プロジェクトのメンバー、Slack 連携など、チームで使うときに決めておくことを説明します。',
      card: '管理者やプロジェクトのメンバー、Slack 連携を設定して、チームで使えます。',
    },
    security: {
      title: '安全性とデータの扱い',
      description:
        'ファイルを開ける人を確かめるしくみ、投稿された HTML を切り離して表示するしくみ、データの保存と削除について説明します。',
      card: '誰がファイルを開けるのか、データがどう扱われるのかを確かめられます。',
    },
    notion: {
      title: 'Notion での作業は、どこまでできるか',
      description:
        'Notion でよくある作業と Artifact Share の機能を並べ、できないことと違いをまとめています。',
      card: 'Notion での作業ごとに、できることと違いを確かめられます。',
    },
    'link-sharing': {
      title: 'リンク共有の詳しい仕様',
      description:
        'リンク共有の設定、期限切れ、Free・Plus・Team の違い、Web・CLI・MCP での使い方を説明します。',
      card: 'リンクを開ける人、期限、プランごとの違いを確かめられます。',
    },
    search: {
      title: '検索の詳しい仕様',
      description:
        '検索の開き方、所有者・プロジェクト・期間での絞り込み、候補の操作、検索対象を説明します。',
      card: '所有者、プロジェクト、期間での絞り込み方と、検索の対象がわかります。',
    },
    bots: {
      title: 'bot とプロジェクトのロール',
      description:
        'プロジェクトのロールの決まり方と、bot をプロジェクトへ追加する方法、bot の作成・責任者・停止について説明します。',
      card: 'ロールの決まり方と、bot の追加や停止の方法がわかります。',
    },
    'workspace-owner': {
      title: 'オーナーの仕事',
      description:
        'ワークスペースのオーナーが担う責任と、請求や管理者の任免など、オーナーだけが行える手続きを説明します。',
      card: '請求や管理者の任免など、オーナーだけが行える手続きがわかります。',
    },
    'workspace-admin': {
      title: '管理者の仕事',
      description:
        'ワークスペースの管理者が日々行うメンバー管理と設定、オーナーに依頼する手続きを説明します。',
      card: '日々のメンバー管理の手順と、オーナーに依頼する手続きがわかります。',
    },
  },
}

export function guideCopy(slug: GuideSlug, locale: Locale): GuideCopy {
  return COPY[locale][slug]
}

export function resolveGuide(slug: string): Guide {
  const guide = GUIDES.find((candidate) => candidate.slug === slug)
  if (!guide) throw new Response('Not Found', { status: 404 })
  return guide
}

export function guidePath(slug: GuideSlug, locale: Locale): string {
  return withLang(`/guides/${slug}`, locale)
}

export function guideMarkdownPath(slug: GuideSlug, locale: Locale): string {
  return `${guidePath(slug, locale)}.md`
}

const GUIDE_PATHS = new Set(
  GUIDES.flatMap(({ slug }) => [guidePath(slug, 'en'), guidePath(slug, 'ja')]),
)

export function isGuidePath(pathname: string): boolean {
  return GUIDE_PATHS.has(pathname)
}

export function isGuideMarkdownPath(pathname: string): boolean {
  return pathname.endsWith('.md') && isGuidePath(pathname.slice(0, -3))
}
