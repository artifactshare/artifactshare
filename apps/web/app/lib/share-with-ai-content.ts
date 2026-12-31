import type { Locale } from '~/i18n/messages'

type TaskRoute = 'mcp' | 'cli'

interface ShareTask {
  id: string
  title: string
  routes: TaskRoute[]
  ask: string
  detail: string
}

export interface ShareWithAiContent {
  title: string
  intro: string
  connectLead: { before: string; link: string; after: string }
  tasksHeading: string
  tasksIntro: string
  askLabel: string
  tasks: ShareTask[]
  nextHeading: string
  nextLinks: { path: string; label: string }[]
  cliOnly: string
  copyLabels: {
    copy: string
    copied: string
    failed: string
  }
  tocTitle: string
  og: {
    title: string
    description: string
  }
}

const EN: ShareWithAiContent = {
  title: 'Use Artifact Share with AI',
  intro:
    'Have your AI share files, update them, and reply to comments. Copy an example below and use it as is.',
  connectLead: {
    before: 'Set up MCP or the CLI from the ',
    link: 'connect guide',
    after: '.',
  },
  tasksHeading: 'What you can do',
  tasksIntro:
    'Just tell your AI what you want. "as" works in place of "Artifact Share" when the request is about sharing, updating, opening, or reading back a share link.',
  askLabel: 'Prompt',
  tasks: [
    {
      id: 'share',
      title: 'Share a file',
      routes: ['mcp', 'cli'],
      ask: 'Share this report on Artifact Share.',
      detail:
        'Turns an HTML or Markdown file into a browser link your team can open.',
    },
    {
      id: 'update',
      title: 'Replace while keeping the same URL',
      routes: ['mcp', 'cli'],
      ask: 'Update the as link with this new version.',
      detail:
        'Replaces the content behind the same URL. Anyone with the link always sees the latest version.',
    },
    {
      id: 'comment',
      title: 'Check comments and reply',
      routes: ['mcp', 'cli'],
      ask: 'Check comments on my as file and reply.',
      detail:
        'Reads comments left on the shared page, summarizes them, and can post replies.',
    },
    {
      id: 'organize',
      title: 'Organize into projects',
      routes: ['mcp', 'cli'],
      ask: 'Move this to the Q3 Report project on as.',
      detail: 'Groups related files into a project so they are easier to find.',
    },
    {
      id: 'visibility',
      title: 'Change who can view',
      routes: ['mcp', 'cli'],
      ask: 'Limit this file to project members. https://artifactshare.com/a/abc123',
      detail:
        'Switches who can see the page — such as the whole workspace, project members only, or only you.',
    },
    {
      id: 'publish-site',
      title: 'Publish a folder or static site',
      routes: ['cli'],
      ask: 'Share this site folder on as.',
      detail:
        'Uploads a folder with linked HTML files and images as a browsable site. Good for multi-page reports with relative links between pages. Up to 25 MB.',
    },
    {
      id: 'download',
      title: 'Download a shared file',
      routes: ['cli'],
      ask: 'Download this file. https://artifactshare.com/a/abc123',
      detail: 'Saves the shared file to your local machine.',
    },
  ],
  nextHeading: 'Next steps',
  nextLinks: [
    { path: '/connect', label: 'Connect your AI' },
    { path: '/guides/ai', label: 'What AI can do, in detail' },
    { path: '/guides/cli', label: 'CLI reference' },
  ],
  cliOnly: 'CLI only',
  copyLabels: {
    copy: 'Copy prompt',
    copied: 'Copied',
    failed: 'Copy failed',
  },
  tocTitle: 'On this page',
  og: {
    title: 'Use Artifact Share with AI',
    description:
      'Turn AI-made HTML into browser links. Use the CLI with Codex, Claude Code, Antigravity, or Grok Build, or remote MCP with Claude, ChatGPT, Grok Build chat, or Claude Cowork.',
  },
}

const JA: ShareWithAiContent = {
  title: 'Artifact Share の AI 連携',
  intro:
    'AI に指示するだけで、ファイルの共有、更新、コメントへの返信ができます。下の例文をコピーして、そのまま使えます。',
  connectLead: {
    before: '始め方は',
    link: 'AI の接続手順',
    after: 'をご覧ください。',
  },
  tasksHeading: 'できること',
  tasksIntro:
    'やりたいことを AI に伝えるだけで使えます。ファイルを共有・更新するときや、共有リンクを開くとき、「Artifact Share」の代わりに「as」と書いても通じます。',
  askLabel: 'プロンプト',
  tasks: [
    {
      id: 'share',
      title: 'ファイルを共有する',
      routes: ['mcp', 'cli'],
      ask: 'このレポートを as で共有して。',
      detail: 'HTML や Markdown を、ブラウザで開けるリンクにします。',
    },
    {
      id: 'update',
      title: '同じ URL のまま更新する',
      routes: ['mcp', 'cli'],
      ask: 'as のリンクをこの新しいバージョンに更新して。',
      detail:
        'URL は変わりません。リンクを受け取った人には、いつも最新の内容が見えます。',
    },
    {
      id: 'comment',
      title: 'コメントを確認して返信する',
      routes: ['mcp', 'cli'],
      ask: 'as のコメントを確認して返信して。',
      detail: '共有ページに付いたコメントを読んで要約し、返信もできます。',
    },
    {
      id: 'organize',
      title: 'プロジェクトに整理する',
      routes: ['mcp', 'cli'],
      ask: 'これを as の Q3 レポートプロジェクトに入れて。',
      detail:
        '関連するファイルをプロジェクトにまとめると、探しやすくなります。',
    },
    {
      id: 'visibility',
      title: '共有範囲を変える',
      routes: ['mcp', 'cli'],
      ask: 'このファイルをメンバーのみにして。 https://artifactshare.com/a/abc123',
      detail:
        '社内全員、プロジェクトのメンバーのみ、自分だけなどに変えられます。',
    },
    {
      id: 'publish-site',
      title: 'フォルダ・静的サイトを共有する',
      routes: ['cli'],
      ask: 'このサイトフォルダを as で共有して。',
      detail:
        '相対リンクでつながった HTML や画像を、フォルダごと共有します。相手はブラウザでそのまま見られます。合計 25 MB までです。',
    },
    {
      id: 'download',
      title: '共有ファイルをダウンロードする',
      routes: ['cli'],
      ask: 'このファイルをダウンロードして。 https://artifactshare.com/a/abc123',
      detail: '共有ページのファイルを、手元のパソコンに保存します。',
    },
  ],
  nextHeading: '次のステップ',
  nextLinks: [
    { path: '/connect', label: 'AI の接続手順' },
    { path: '/guides/ai', label: 'AI でできることの詳しい説明' },
    { path: '/guides/cli', label: 'CLI リファレンス' },
  ],
  cliOnly: 'CLI のみ',
  copyLabels: {
    copy: '例文をコピー',
    copied: 'コピーしました',
    failed: 'コピーに失敗しました',
  },
  tocTitle: 'このページの内容',
  og: {
    title: 'Artifact Share の AI 連携',
    description:
      'AI が作った HTML をブラウザで開けるリンクに。Codex、Claude Code、Antigravity、Grok Build では CLI を使えます。Claude、ChatGPT、Grok Build のチャットや Claude Cowork では、リモート MCP を使えます。',
  },
}

export function shareWithAiContent(locale: Locale): ShareWithAiContent {
  return locale === 'ja' ? JA : EN
}
