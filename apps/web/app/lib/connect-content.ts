import type { Locale } from '~/i18n/messages'
import {
  CONNECT_AI_AGENTS_ANCHOR,
  CONNECT_ANTIGRAVITY_ANCHOR,
} from './connect-link'
import {
  claudeCustomConnectorUrl,
  cursorMcpInstallUrl,
  MCP_CONNECTOR_URL,
  MCP_OAUTH_SCOPES,
  oauthAuthorizePath,
  oauthTokenPath,
} from './mcp-metadata'
import { APEX_HOST } from './hosts'

export const CLAUDE_INSTALL_URL = claudeCustomConnectorUrl(
  'Artifact Share',
  MCP_CONNECTOR_URL,
)
export const CURSOR_INSTALL_URL = cursorMcpInstallUrl(
  'Artifact Share',
  MCP_CONNECTOR_URL,
)

const cursorMcpJson = `{
  "mcpServers": {
    "Artifact Share": { "url": "${MCP_CONNECTOR_URL}" }
  }
}`

const antigravityMcpCommand = `agy mcp add artifactshare ${MCP_CONNECTOR_URL}`

const geminiFormValues = {
  authorizationUrl: `https://${APEX_HOST}${oauthAuthorizePath}`,
  tokenUrl: `https://${APEX_HOST}${oauthTokenPath}`,
  scopes: MCP_OAUTH_SCOPES.join(' '),
}

const aiAgentSnippetCommands = {
  init: 'npx --yes @artifactshare/cli init',
  ci: 'ARTIFACTSHARE_TOKEN=your_token npx --yes @artifactshare/cli share ./report.html',
}

const enAiAgentSnippets = [
  { step: 1, code: aiAgentSnippetCommands.init, name: 'Prompt' },
]

const jaAiAgentSnippets = [
  { step: 1, code: aiAgentSnippetCommands.init, name: 'プロンプト' },
]

interface Note {
  label: string
  body: string
  code?: string
  codeName?: string
}

interface Choice {
  label: string
  badge: string
  body: string
  links: { href: string; label: string }[]
}

interface CopyLabels {
  copy: string
  copied: string
  failed: string
}

type ConnectStep =
  | string
  | {
      text: string
      link?: { href: string; label: string }
      after?: string
      substeps?: string[]
    }

export interface GeminiSetupContent {
  issue: string
  issuing: string
  issued: string
  issuedNote: string
  failed: string
  notIssued: string
  copy: string
  copied: string
  copyFailed: string
  copyField: (label: string) => string
  copiedField: (label: string) => string
  clientIdLabel: string
  clientSecretLabel: string
  fieldsBeforeClient: GeminiField[]
  fieldsAfterClient: GeminiField[]
}

interface GeminiField {
  label: string
  value: string
  copyable: boolean
}

interface Host {
  id: string
  heading: string
  oneClick?: {
    lead: string
    label: string
    href: string
    dialog: string
    fallbackLead: string
  }
  lead?: string
  note?: string
  stepsHeading?: string
  steps: ConnectStep[]
  followUp?: {
    heading: string
    steps: ConnectStep[]
    command?: { step: number; code: string; name: string }
  }
  codeBlock?: string
  codeBlockName?: string
  codeBlockStep?: number
  urlStep?: number
  snippets?: { step: number; code: string; name: string }[]
  geminiSetup?: GeminiSetupContent & { step: number }
}

interface OgContent {
  title: string
  description: string
  cardHeadline: string
  cardSubhead: string
}

interface GuideFreshnessContent {
  verifiedDate: string
  targetUi: string
  note: string
}

export interface ConnectContent {
  title: string
  intro: string
  capabilities: string
  guideFreshness: GuideFreshnessContent
  choiceHeading: string
  choices: Choice[]
  guideLead: string
  guideLinkLabel: string
  copyLabels: CopyLabels
  codeCopyLabels: CopyLabels
  commandCopyLabels: CopyLabels
  notesHeading: string
  notes: Note[]
  hosts: Host[]
  og: OgContent
}

const VERIFIED_DATE = '2026-07-18'

const EN: ConnectContent = {
  title: 'Connect Artifact Share to your AI',
  intro:
    'Artifact Share turns HTML made by AI into browser links. It also supports Markdown, PDF, MP4 video, folders, and static sites, with content replacement without changing the URL, history, comments, and project organization.',
  capabilities:
    'Use the CLI with Codex, Claude Code, Antigravity, and Grok Build. Connect Claude, ChatGPT, Gemini for business, Antigravity, Grok Build chat, and Claude Cowork through remote MCP.',
  guideFreshness: {
    verifiedDate: VERIFIED_DATE,
    targetUi: 'ChatGPT Web',
    note: 'ChatGPT MCP apps work only on ChatGPT Web and are not supported on mobile.',
  },
  choiceHeading: 'Choose your entry point',
  choices: [
    {
      label: 'AI agents',
      badge: 'CLI',
      body: 'Use the CLI with Codex, Claude Code, Antigravity, or Grok Build to share local files, folders, and multi-file sites.',
      links: [
        { href: `#${CONNECT_AI_AGENTS_ANCHOR}`, label: 'Start with the CLI' },
      ],
    },
    {
      label: 'AI chat',
      badge: 'MCP',
      body: 'Connect the Artifact Share MCP server in Claude, ChatGPT, Gemini for business, Antigravity, or Grok Build chat. Handy when you want to quickly share something you made in the conversation.',
      links: [
        { href: '#claude', label: 'Claude' },
        { href: '#chatgpt', label: 'ChatGPT' },
        { href: '#gemini', label: 'Gemini for business' },
        { href: `#${CONNECT_ANTIGRAVITY_ANCHOR}`, label: 'Antigravity' },
        { href: '#cursor', label: 'Grok Build' },
      ],
    },
  ],
  guideLead: 'Wondering what you can do once connected?',
  guideLinkLabel: 'See what you can do',
  copyLabels: {
    copy: 'Copy URL',
    copied: 'Copied',
    failed: 'Copy failed',
  },
  codeCopyLabels: {
    copy: 'Copy JSON',
    copied: 'Copied',
    failed: 'Copy failed',
  },
  commandCopyLabels: {
    copy: 'Copy command',
    copied: 'Copied',
    failed: 'Copy failed',
  },
  notesHeading: 'Notes',
  notes: [
    {
      label: 'Using more than one Google account',
      body: 'If you regularly switch between workspaces or Google accounts, the CLI is usually the clearer route because you can keep the account for each job separate. MCP connections are tied to one Google account at a time; when you connect, pick the account you want from Google’s account chooser. To switch, connect again and choose a different account.',
    },
    {
      label: 'CI and non-interactive environments',
      body: 'Use an API token instead of browser sign-in. Issue a token from Settings, then pass it with ARTIFACTSHARE_TOKEN.',
      code: aiAgentSnippetCommands.ci,
      codeName: 'Terminal',
    },
  ],
  hosts: [
    {
      id: CONNECT_AI_AGENTS_ANCHOR,
      heading:
        'Set up the CLI for Codex, Claude Code, Antigravity, or Grok Build',
      lead: 'Paste this prompt into Codex, Claude Code, Antigravity, or Grok Build from your project.',
      steps: [
        'Paste this prompt into your agent from the project.',
        'When the browser opens, confirm the code, sign in with Google or Microsoft, and approve the CLI.',
        {
          text: 'Done. Next, see ',
          link: {
            href: '/share-with-ai',
            label: 'using Artifact Share from AI',
          },
          after: '.',
        },
      ],
      snippets: enAiAgentSnippets,
    },
    {
      id: 'claude',
      heading: 'Claude',
      oneClick: {
        lead: 'The quickest way is the prefilled connector link:',
        label: 'Add Artifact Share to Claude',
        href: CLAUDE_INSTALL_URL,
        dialog:
          'Claude opens the add-custom-connector dialog with the name and URL filled in; review them and choose "Add".',
        fallbackLead: 'If the link doesn’t open the dialog, add it by hand:',
      },
      steps: [
        'Open "Customize" in the Claude sidebar, then select "Connectors".',
        'Choose "+", then "Add custom connector".',
        'Use "Artifact Share" as the name, paste this MCP server URL, then select "Add".',
        'Select "Connect" on the connector, then sign in with Google or Microsoft when prompted.',
        'In a chat, open "+", then "Connectors", and turn Artifact Share on.',
      ],
      urlStep: 3,
    },
    {
      id: 'chatgpt',
      heading: 'ChatGPT',
      lead: 'Set up Artifact Share in ChatGPT Web. The entry point depends on your plan and permissions. Pro may show Plugins and Security and login, while Business, Enterprise, and Edu use Apps.',
      note: 'ChatGPT features, UI labels, and permissions may change. If your UI looks different, look for Developer mode under Plugins or Apps in Settings, or check Settings > Security and login.',
      steps: [
        'Open ChatGPT on the web.',
        {
          text: 'Follow the path for your plan and role:',
          substeps: [
            'Pro: Open Settings > Plugins. If needed, enable Developer mode under Settings > Security and login. Then return to Plugins or Apps and look for Create.',
            'Business: Workspace admins and owners open Workspace settings > Apps > Create.',
            'Enterprise / Edu: Authorized users enable Developer mode under Settings > Apps > Advanced settings, then open Apps > Create.',
          ],
        },
        'Enter Artifact Share as the name and use this MCP server URL as the MCP server endpoint.',
        'Set authentication to OAuth.',
        'Select Scan Tools and review the detected tools.',
        'Select Create.',
        'Sign in with Google or Microsoft when prompted.',
      ],
      urlStep: 3,
    },
    {
      id: 'gemini',
      heading: 'Gemini for business',
      lead: 'A Google Workspace administrator adds Artifact Share once. After that, each member connects with their own Google account.',
      note: 'This needs Gemini for business (Team or Enterprise). It is separate from the Gemini app at gemini.google.com, which does not support this setup. Google is still rolling it out, so your organization may not have it yet.',
      stepsHeading: 'Administrator (once)',
      steps: [
        {
          text: 'Open the ',
          link: {
            href: 'https://gemini.admin.google.com',
            label: 'Gemini admin console',
          },
          after: ', then choose Library > Connectors > Add MCP Server.',
        },
        'Issue a client ID and secret here, then copy each value into the form. The rows follow the order of the form.',
        'Select Verify, then Create. If Verify fails, check that PKCE is on and HTTP Basic is off, and paste the client ID and secret again.',
        'Choose Manage access on the connector and sign in to Artifact Share when prompted. The tools appear after that. Set Delete Artifact and Delete Comment to Ask, so nothing is deleted without confirmation, then save.',
      ],
      followUp: {
        heading: 'Each member',
        steps: [
          {
            text: 'Open ',
            link: {
              href: 'https://enterprise.gemini.google.com',
              label: 'Gemini for business',
            },
            after:
              ', connect Artifact Share, and sign in with your own Google account. To check it, ask “List my Artifact Share projects”.',
          },
        ],
      },
      geminiSetup: {
        step: 2,
        issue: 'Issue client ID and secret',
        issuing: 'Issuing…',
        issued: 'Issued',
        issuedNote:
          'The secret is shown only now. Copy it into the form before you leave this page, and do not share it. If you lose it, reload this page and issue a new pair.',
        failed:
          'Could not issue a client ID and secret. Check your connection, wait a minute, then try again.',
        notIssued: 'Issue it with the button above',
        copy: 'Copy',
        copied: 'Copied',
        copyFailed: 'Failed',
        copyField: (label) => `Copy: ${label}`,
        copiedField: (label) => `Copied: ${label}`,
        clientIdLabel: 'Client ID',
        clientSecretLabel: 'Client secret',
        fieldsBeforeClient: [
          { label: 'Name', value: 'Artifact Share', copyable: true },
          { label: 'Server URL', value: MCP_CONNECTOR_URL, copyable: true },
          { label: 'Authentication', value: 'OAuth 2.0', copyable: false },
        ],
        fieldsAfterClient: [
          {
            label: 'Authorization URL',
            value: geminiFormValues.authorizationUrl,
            copyable: true,
          },
          {
            label: 'Authorization URL Parameters',
            value: 'Leave blank',
            copyable: false,
          },
          {
            label: 'Token URL',
            value: geminiFormValues.tokenUrl,
            copyable: true,
          },
          { label: 'Scopes', value: geminiFormValues.scopes, copyable: true },
          { label: 'Enable PKCE Support', value: 'On', copyable: false },
          {
            label: 'Use HTTP Basic Authentication',
            value: 'Off',
            copyable: false,
          },
        ],
      },
    },
    {
      id: CONNECT_ANTIGRAVITY_ANCHOR,
      heading: 'Antigravity',
      lead: 'For development, start with the Artifact Share CLI at the top of this page. Antigravity can then share local files, folders, and whole sites. To use Artifact Share without installing its CLI, add the MCP server.',
      note: 'If "MCP Servers" is missing, open "Settings" > "General" > "Interface Layout" and switch to "Software Engineering".',
      stepsHeading: 'Antigravity app',
      steps: [
        'Open "Plugins", then "Installed". Next to "MCP Servers", select "Add MCP Server" (+), then "+\u00a0Custom".',
        'Paste this URL into "Server URL", then select "Continue".',
        'Enter "artifactshare" as the name, leave "OAuth client" on "Automatic", then select "Add".',
        'Select "Authenticate" next to artifactshare. In the browser, sign in with Google or Microsoft and select "Allow".',
        'The browser shows an authorization code. Copy it, go back to Antigravity, paste it into "Enter authorization code", and select "Submit". A green dot next to artifactshare means you are connected.',
      ],
      urlStep: 2,
      followUp: {
        heading: 'Antigravity CLI',
        steps: [
          'Run this command in a terminal. Skip it if you already added the server in the Antigravity app or IDE, because they share one server list.',
          'Start "agy" and enter "/mcp".',
          'Select artifactshare, press Enter, and choose "Authenticate". In the browser, sign in with Google or Microsoft and select "Allow".',
          'Copy the authorization code from the browser and paste it into the terminal. [Authed] next to artifactshare means you are connected.',
        ],
        command: { step: 1, code: antigravityMcpCommand, name: 'Terminal' },
      },
    },
    {
      id: 'cursor',
      heading: 'Grok Build',
      oneClick: {
        lead: 'The quickest way is the one-click install link:',
        label: 'Add Artifact Share to Grok Build',
        href: CURSOR_INSTALL_URL,
        dialog:
          'Grok Build opens and asks whether to install the server, with the name and URL filled in. Approve the request. Sign in with Google or Microsoft if prompted.',
        fallbackLead: 'If the link doesn’t open Grok Build, add it by hand:',
      },
      steps: [
        'Open ~/.cursor/mcp.json, or create it if it isn’t there. The .cursor folder is a hidden folder in your home directory. Grok Build keeps its settings there, and the grok command reads the same file.',
        'If the file is empty, paste this. If it already lists other servers, add only the "Artifact Share" line inside "mcpServers".',
        'Save the file and restart Grok Build. Open "Customize" in the sidebar, then "MCPs", and check that Artifact Share is listed. Sign in with Google or Microsoft if prompted.',
      ],
      codeBlock: cursorMcpJson,
      codeBlockName: 'mcp.json',
      codeBlockStep: 2,
    },
  ],
  og: {
    title: 'Connect Artifact Share to your AI',
    description:
      'Bring Artifact Share into Claude, ChatGPT, Gemini for business, Antigravity, or Grok Build with MCP, or use the CLI from AI agents — open, share, update, comment on, and organize your work.',
    cardHeadline: 'Connect Artifact Share to your AI',
    cardSubhead:
      'MCP in Claude, ChatGPT, Gemini for business, Antigravity, and Grok Build — or the CLI from AI agents.',
  },
}

const JA: ConnectContent = {
  title: 'AI に Artifact Share を接続する',
  intro:
    'Artifact Share は、AI が作った HTML をブラウザで開けるリンクにするサービスです。Markdown、PDF、MP4 動画、フォルダ、静的サイトにも対応しており、同じ URL のまま更新でき、履歴の確認やコメント、プロジェクトでの整理もできます。',
  capabilities:
    'Codex、Claude Code、Antigravity、Grok Build では CLI を使います。Claude、ChatGPT、Gemini for business、Antigravity、Grok Build のチャット、Claude Cowork ではリモート MCP で接続します。',
  guideFreshness: {
    verifiedDate: VERIFIED_DATE,
    targetUi: 'ChatGPT Web',
    note: 'ChatGPT の MCP アプリは ChatGPT Web のみ対応しており、モバイル版では使えません。',
  },
  choiceHeading: '接続方法を選ぶ',
  choices: [
    {
      label: 'AI エージェント',
      badge: 'CLI',
      body: 'Codex、Claude Code、Antigravity、Grok Build では、CLI からローカルのファイル、フォルダ、複数ファイルのサイトを共有できます。',
      links: [
        { href: `#${CONNECT_AI_AGENTS_ANCHOR}`, label: 'CLI から始める' },
      ],
    },
    {
      label: 'チャット AI',
      badge: 'MCP',
      body: 'Claude、ChatGPT、Gemini for business、Antigravity、Grok Build のチャットに Artifact Share の MCP サーバーを接続します。会話の中で作ったものを手軽に共有したいときに便利です。',
      links: [
        { href: '#claude', label: 'Claude' },
        { href: '#chatgpt', label: 'ChatGPT' },
        { href: '#gemini', label: 'Gemini for business' },
        { href: `#${CONNECT_ANTIGRAVITY_ANCHOR}`, label: 'Antigravity' },
        { href: '#cursor', label: 'Grok Build' },
      ],
    },
  ],
  guideLead: '接続したあとの使い方はこちらです。',
  guideLinkLabel: 'できることを見る',
  copyLabels: {
    copy: 'URL をコピー',
    copied: 'コピーしました',
    failed: 'コピーできません',
  },
  codeCopyLabels: {
    copy: 'JSON をコピー',
    copied: 'コピーしました',
    failed: 'コピーできません',
  },
  commandCopyLabels: {
    copy: 'コマンドをコピー',
    copied: 'コピーしました',
    failed: 'コピーできません',
  },
  notesHeading: '補足',
  notes: [
    {
      label: '複数の Google アカウントを使うとき',
      body: 'ワークスペースや Google アカウントを切り替えて使うことが多い場合は、CLI がおすすめです。仕事ごとに使うアカウントを分けやすくなります。MCP の接続は 1 つの Google アカウントに紐づくため、接続するときに Google のアカウント選択画面で使いたいアカウントを選んでください。切り替えるときは、もう一度接続して別のアカウントを選びます。',
    },
    {
      label: 'CI・非対話環境で使うとき',
      body: 'ブラウザでログインせず、API トークンを使います。設定画面でトークンを発行し、ARTIFACTSHARE_TOKEN で渡してください。',
      code: aiAgentSnippetCommands.ci,
      codeName: 'ターミナル',
    },
  ],
  hosts: [
    {
      id: CONNECT_AI_AGENTS_ANCHOR,
      heading:
        'Codex、Claude Code、Antigravity、Grok Build に CLI をセットアップ',
      lead: 'Codex、Claude Code、Antigravity、Grok Build でプロジェクトを開き、このプロンプトを貼り付けます。',
      steps: [
        'プロジェクトを開いた状態で、このプロンプトをエージェントの入力欄に貼り付けます。',
        'ブラウザが開いたら、コードを確認して Google か Microsoft でログインし、CLI を承認します。',
        {
          text: '完了です。次に「',
          link: {
            href: '/ja/share-with-ai',
            label: 'Artifact Share の AI 連携',
          },
          after: '」をご覧ください。',
        },
      ],
      snippets: jaAiAgentSnippets,
    },
    {
      id: 'claude',
      heading: 'Claude',
      oneClick: {
        lead: '名前と URL が入力済みの追加リンクを使うのが、いちばん簡単です。',
        label: 'Artifact Share を Claude に追加',
        href: CLAUDE_INSTALL_URL,
        dialog:
          'Claude で「カスタムコネクタを追加」の画面が開くので、名前と URL を確認して「追加」を選びます。',
        fallbackLead: 'リンクで画面が開かない場合は、手動で追加します。',
      },
      steps: [
        'Claude のサイドメニューから「カスタマイズ」を開き、「コネクタ」を選びます。',
        '「＋」から「カスタムコネクタを追加」を選びます。',
        '名前を「Artifact Share」にし、この MCP サーバー URL を貼り付けてから「追加」を選びます。',
        'コネクタの「接続」を選び、求められたら Google か Microsoft でログインします。',
        'チャットでは入力欄の「＋」から「コネクタ」を開き、Artifact Share を有効にします。',
      ],
      urlStep: 3,
    },
    {
      id: 'chatgpt',
      heading: 'ChatGPT',
      lead: 'ChatGPT Web で設定します。設定する画面はプランと権限によって異なります。Pro では「Plugins」と「セキュリティとログイン」が表示される場合があります。Business、Enterprise、Edu では「Apps」を使います。',
      note: 'ChatGPT の機能、画面名、権限は変わることがあります。表示が異なる場合は、「設定」の「Plugins」または「Apps」から「Developer mode」を探すか、「設定」>「セキュリティとログイン」を確認してください。',
      steps: [
        'ChatGPT Web を開きます。',
        {
          text: 'プランと権限に応じた設定画面を開きます。',
          substeps: [
            'Pro: 「設定」>「Plugins」を開きます。必要なら「設定」>「セキュリティとログイン」で「Developer mode」を有効にし、「Plugins」または「Apps」に戻って「Create」を探します。',
            'Business: 管理者またはオーナーは、「Workspace settings」>「Apps」>「Create」を開きます。',
            'Enterprise / Edu: 利用を許可されたユーザーは、「設定」>「Apps」>「Advanced settings」で「Developer mode」を有効にしてから、「Apps」>「Create」を開きます。',
          ],
        },
        '名前に Artifact Share を入力し、MCP server endpoint にこの MCP サーバー URL を設定します。',
        '認証方式に OAuth を選びます。',
        '「Scan Tools」を選び、検出されたツールを確認します。',
        '「Create」を選びます。',
        '求められたら Google か Microsoft でログインします。',
      ],
      urlStep: 3,
    },
    {
      id: 'gemini',
      heading: 'Gemini for business',
      lead: 'Google Workspace の管理者が一度だけ Artifact Share を追加します。そのあと、メンバーがそれぞれ自分の Google アカウントで接続します。',
      note: 'Gemini for business（Team または Enterprise）が必要です。gemini.google.com の Gemini アプリとは別のサービスで、Gemini アプリではこの設定はできません。Google が順次提供しているため、会社によってはまだ使えないことがあります。',
      stepsHeading: '管理者の作業（一度だけ）',
      steps: [
        {
          text: '',
          link: {
            href: 'https://gemini.admin.google.com',
            label: 'Gemini の管理画面',
          },
          after:
            'を開き、「ライブラリ」>「コネクタ」>「MCP サーバーを追加」を選びます。',
        },
        'ここでクライアント ID とシークレットを発行し、それぞれの値をフォームにコピーします。フォームと同じ順に並んでいます。',
        '「所有権を証明」を押してから「作成」を押します。「所有権を証明」で失敗したら、PKCE がオン、HTTP Basic 認証がオフになっているか確かめ、クライアント ID とシークレットを貼り直してください。',
        '追加したコネクタの「アクセスを管理する」を開き、「ログイン」から Artifact Share に接続すると、ツールが並びます。「Delete Artifact」と「Delete Comment」は「質問を作成」（毎回確認するという意味です）にしておくと、確認なしに削除されません。最後に「保存」を押します。',
      ],
      followUp: {
        heading: 'メンバーそれぞれの作業',
        steps: [
          {
            text: '',
            link: {
              href: 'https://enterprise.gemini.google.com',
              label: 'Gemini for business',
            },
            after:
              'を開いて Artifact Share を接続し、自分の Google アカウントでログインします。「Artifact Share のプロジェクトを一覧にして」と指示すると、つながったか確かめられます。',
          },
        ],
      },
      geminiSetup: {
        step: 2,
        issue: 'クライアント ID とシークレットを発行',
        issuing: '発行しています…',
        issued: '発行しました',
        issuedNote:
          'シークレットが表示されるのは一度だけです。このページを離れる前にフォームへコピーし、ほかの人には共有しないでください。なくしたときは、このページを再読み込みして発行し直します。',
        failed:
          'クライアント ID とシークレットを発行できませんでした。通信状況を確かめ、1 分ほど待ってからもう一度お試しください。',
        notIssued: '上のボタンで発行してください',
        copy: 'コピー',
        copied: 'コピー済み',
        copyFailed: '失敗',
        copyField: (label) => `コピー: ${label}`,
        copiedField: (label) => `コピーしました: ${label}`,
        clientIdLabel: 'クライアント ID',
        clientSecretLabel: 'クライアント シークレット',
        fieldsBeforeClient: [
          { label: '名前', value: 'Artifact Share', copyable: true },
          { label: 'サーバーの URL', value: MCP_CONNECTOR_URL, copyable: true },
          { label: '認証方法', value: 'OAuth 2.0', copyable: false },
        ],
        fieldsAfterClient: [
          {
            label: '認証 URL',
            value: geminiFormValues.authorizationUrl,
            copyable: true,
          },
          {
            label: '承認 URL パラメータ',
            value: '空欄のまま',
            copyable: false,
          },
          {
            label: 'トークンの URL',
            value: geminiFormValues.tokenUrl,
            copyable: true,
          },
          { label: 'スコープ', value: geminiFormValues.scopes, copyable: true },
          {
            label: 'PKCE サポートを有効にする',
            value: 'オン',
            copyable: false,
          },
          {
            label: 'HTTP Basic 認証を使用する',
            value: 'オフ',
            copyable: false,
          },
        ],
      },
    },
    {
      id: CONNECT_ANTIGRAVITY_ANCHOR,
      heading: 'Antigravity',
      lead: '開発で使うなら、このページの最初にある Artifact Share の CLI から始めるのがおすすめです。ローカルのファイルやフォルダ、サイト全体を Antigravity から共有できます。Artifact Share の CLI を入れずに使いたいときは、MCP サーバーを追加します。',
      note: '「MCP Servers」が見当たらないときは、「Settings」>「General」>「Interface Layout」を「Software Engineering」に切り替えてください。',
      stepsHeading: 'Antigravity アプリ',
      steps: [
        '「Plugins」>「Installed」を開き、「MCP Servers」の「Add MCP Server」（＋）から「+\u00a0Custom」を選びます。',
        '「Server URL」にこの URL を貼り付け、「Continue」を選びます。',
        '名前を「artifactshare」にし、「OAuth client」は「Automatic」のまま「Add」を選びます。',
        'artifactshare の「Authenticate」を選びます。開いたブラウザで Google か Microsoft でログインし、「許可する」を選びます。',
        'ブラウザに表示された認証コードをコピーして Antigravity に戻り、「Enter authorization code」に貼り付けて「Submit」を選びます。artifactshare に緑の点が付けば接続完了です。',
      ],
      urlStep: 2,
      followUp: {
        heading: 'Antigravity CLI',
        steps: [
          'ターミナルで次のコマンドを実行します。Antigravity のアプリや IDE とサーバー一覧は共通なので、そちらで追加済みならこの手順は不要です。',
          '「agy」を起動し、「/mcp」と入力します。',
          'artifactshare を選んで Enter を押し、「Authenticate」を選びます。開いたブラウザで Google か Microsoft でログインし、「許可する」を選びます。',
          'ブラウザに表示された認証コードをコピーし、ターミナルに貼り付けます。artifactshare に [Authed] と表示されれば接続完了です。',
        ],
        command: { step: 1, code: antigravityMcpCommand, name: 'ターミナル' },
      },
    },
    {
      id: 'cursor',
      heading: 'Grok Build',
      oneClick: {
        lead: 'ワンクリックで追加できるリンクを使うのが、いちばん簡単です。',
        label: 'Artifact Share を Grok Build に追加',
        href: CURSOR_INSTALL_URL,
        dialog:
          'Grok Build が開き、名前と URL が入った状態でサーバーを追加するか確認されるので、承認します。求められたら Google か Microsoft でログインします。',
        fallbackLead:
          'リンクで Grok Build が開かない場合は、手動で追加します。',
      },
      steps: [
        '~/.cursor/mcp.json を開きます。なければ作ります。.cursor はホームフォルダにある隠しフォルダで、Grok Build の設定が入っています。grok コマンドも同じファイルを読みます。',
        'ファイルが空なら、次の設定を貼り付けます。ほかのサーバーがすでにある場合は、"mcpServers" の中に "Artifact Share" の行だけを追加します。',
        'ファイルを保存して Grok Build を再起動します。サイドバーの「Customize」から「MCPs」を開き、Artifact Share が表示されることを確認します。求められたら Google か Microsoft でログインします。',
      ],
      codeBlock: cursorMcpJson,
      codeBlockName: 'mcp.json',
      codeBlockStep: 2,
    },
  ],
  og: {
    title: 'AI に Artifact Share を接続する',
    description:
      'Claude・ChatGPT・Gemini for business・Antigravity・Grok Build に MCP で追加するか、AI エージェントから CLI で使えます。共有・更新・コメント・整理まで、チャットやシェルを開いたまま行えます。',
    cardHeadline: 'AI に Artifact Share を接続する',
    cardSubhead:
      'MCP は Claude・ChatGPT・Gemini for business・Antigravity・Grok Build から、CLI は AI エージェントから使えます。',
  },
}

const CONNECT: Record<Locale, ConnectContent> = { en: EN, ja: JA }

export function connectContent(locale: Locale): ConnectContent {
  return CONNECT[locale] ?? CONNECT.en
}
