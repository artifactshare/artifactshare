import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { env } from 'cloudflare:workers'
import type { AnyMessageBlock } from 'slack-cloudflare-workers'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { constantTimeEqual, hmacSha256 } from '~/lib/hmac'
import {
  signSlackState,
  verifySlackState,
} from '~/services/slack/slack-state.server'
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  MESSAGES,
  type Locale,
  type TKey,
} from '~/i18n/messages'
import { nowIso } from '~/lib/datetime'
import { displayTitle } from '~/lib/display-title'
import {
  bodyPreviewEligible,
  isVisibility,
  type ArtifactKind,
  type Visibility,
} from '~/lib/shareable-types'
import { loadPreviewExcerpt } from '~/services/content.server'
import type { Db } from '../db.server'
import { openShareable, requireWorkspaceAdmin } from '~/modules/access'
import type { TeamMutationResult } from '~/modules/membership'
import { escapeSlackText } from '~/lib/slack-escape'

export interface SlackLinkSharedEvent {
  team_id?: string
  user: string
  channel: string
  message_ts: string
  links: Array<{ url: string }>
}

export interface SlackUnfurlClient {
  chatUnfurl(payload: SlackUnfurlPayload): Promise<unknown>
  usersInfo(user: string): Promise<{ ok: boolean; email: string | null }>
}

export const SLACK_INSTALL_BOT_SCOPES = [
  'chat:write',
  'links:read',
  'links:write',
  'users:read',
  'users:read.email',
] as const

function normalizeSlackScopes(value: string): string {
  return [...new Set(value.split(/[\s,]+/u).filter(Boolean))].sort().join(',')
}

export function hasSlackBotScope(
  scopes: string | null,
  required: string,
): boolean {
  return (
    scopes !== null &&
    normalizeSlackScopes(scopes).split(',').includes(required)
  )
}

export type SlackUnfurlPayload =
  | {
      channel: string
      ts: string
      unfurls: Record<string, never>
      user_auth_required: true
      user_auth_url: string
      user_auth_message: string
      user_auth_blocks: AnyMessageBlock[]
    }
  | {
      channel: string
      ts: string
      unfurls: Record<string, { fallback: string; blocks: AnyMessageBlock[] }>
      user_auth_required?: never
    }

interface ShareableForUnfurl {
  id: string
  name: string
  derived_title: string | null
  title_override: string | null
  artifact_kind: ArtifactKind
  visibility: Visibility
  workspace_id: string
  owner_user_id: string
  container_id: string | null
  container_kind: 'project' | 'inbox' | null
  container_base_visibility: 'workspace' | 'private' | null
  container_name: string | null
  owner_email: string | null
  owner_name: string | null
  owner_locale: string | null
  current_version_id: string
  r2_key: string
  created_at: string
}

interface ResolvedSlackUser {
  id: string
  email: string | null
  emailVerified: boolean
  workspaceId: string | null
}

// quirk(slack): error responses carry only ok and error, so every field is optional.
const slackTeamSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
})
const slackApiEnvelopeSchema = z.looseObject({
  ok: z.boolean().optional(),
  error: z.string().optional(),
})
const slackUsersInfoSchema = z.object({
  ok: z.boolean().optional(),
  user: z
    .object({
      profile: z.object({ email: z.string().optional() }).optional(),
    })
    .optional(),
})
const slackBotOauthSchema = z.object({
  ok: z.boolean().optional(),
  error: z.string().optional(),
  access_token: z.string().optional(),
  bot_user_id: z.string().optional(),
  scope: z.string().optional(),
  team: slackTeamSchema.optional(),
})
const slackWebhookOauthSchema = z.object({
  ok: z.boolean().optional(),
  error: z.string().optional(),
  incoming_webhook: z
    .object({
      url: z.string().optional(),
      channel_id: z.string().optional(),
      channel: z.string().optional(),
      configuration_url: z.string().optional(),
    })
    .optional(),
  team: slackTeamSchema.optional(),
})
const slackRevokeSchema = z.object({
  ok: z.boolean().optional(),
  error: z.string().optional(),
  revoked: z.boolean().optional(),
})

async function readSlackJson<Schema extends z.ZodType>(
  response: Response,
  schema: Schema,
): Promise<z.infer<Schema>> {
  let raw: unknown
  try {
    raw = await response.json()
  } catch {
    throw new Error(`Slack API returned a non-JSON body (${response.status})`)
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(
      `Slack API returned an unexpected body (${response.status})`,
    )
  }
  return parsed.data
}

class SlackWebClient implements SlackUnfurlClient {
  constructor(private readonly botToken: string) {}

  chatUnfurl(payload: SlackUnfurlPayload): Promise<unknown> {
    return slackApi(this.botToken, 'chat.unfurl', payload)
  }

  async usersInfo(
    user: string,
  ): Promise<{ ok: boolean; email: string | null }> {
    const result = slackUsersInfoSchema.parse(
      await slackApi(this.botToken, 'users.info', { user }),
    )
    return {
      ok: result.ok === true,
      email: result.user?.profile?.email ?? null,
    }
  }
}

export async function processSlackLinkShared(
  db: Db,
  event: SlackLinkSharedEvent,
  requestUrl: string,
  clientFactory: (botToken: string) => SlackUnfurlClient = (botToken) =>
    new SlackWebClient(botToken),
): Promise<void> {
  const teamId = event.team_id
  if (!teamId) return

  const workspace = await db
    .selectFrom('slack_workspaces')
    .select(['team_id', 'bot_token'])
    .where('team_id', '=', teamId)
    .executeTakeFirst()
  if (!workspace) return

  const links = event.links
    .map((link) => ({ url: link.url, shortId: extractShareableId(link.url) }))
    .filter((link): link is { url: string; shortId: string } =>
      Boolean(link.shortId),
    )
  if (links.length === 0) return

  const client = clientFactory(workspace.bot_token)

  // 各 link は理論上独立で Promise.all 並列化可能だが、(1) Slack
  // chat.unfurl の rate limit (tier 4、50 req/min) を 1 イベント burst で
  // 食う、(2) 典型的に links は 1-3 件で sequential のレイテンシ差が
  // 小さい、の 2 点から
  // sequential のまま残す。
  for (const link of links) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    const shareable = await getShareableForUnfurl(db, link.shortId)
    if (!shareable) continue

    const user = await resolveSlackUser(db, client, teamId, event.user)
    if (!user) {
      try {
        await client.chatUnfurl(await buildConnectCtaPayload(event, requestUrl))
      } catch (error) {
        if (
          !(error instanceof SlackApiError) ||
          error.code !== 'cannot_auth_user'
        )
          throw error
        console.info('slack_connect_prompt_refused', { code: error.code })
        return
      }
      continue
    }
    if (!isVisibility(shareable.visibility)) continue

    const opened = await openShareable(db, {
      shareableId: shareable.id,
      viewerUserId: user.id,
      now: new Date().toISOString(),
    })
    if (opened.kind !== 'open') continue

    const excerpt = bodyPreviewEligible(
      shareable.visibility,
      shareable.container_base_visibility,
    )
      ? await loadPreviewExcerpt(shareable.r2_key, shareable.artifact_kind)
      : null

    await client.chatUnfurl(
      buildRichUnfurlPayload(event, link.url, shareable, requestUrl, {
        excerpt,
      }),
    )
  }
}

export async function upsertSlackUserLink(
  db: Db,
  teamId: string,
  slackUserId: string,
  artifactshareUserId: string,
): Promise<void> {
  const now = nowIso()
  const existing = await db
    .selectFrom('slack_user_links')
    .select('id')
    .where('slack_team_id', '=', teamId)
    .where('slack_user_id', '=', slackUserId)
    .executeTakeFirst()

  if (existing) {
    await db
      .updateTable('slack_user_links')
      .set({ artifactshare_user_id: artifactshareUserId, linked_at: now })
      .where('id', '=', existing.id)
      .execute()
    return
  }

  await db
    .insertInto('slack_user_links')
    .values({
      id: nanoid(),
      slack_team_id: teamId,
      slack_user_id: slackUserId,
      artifactshare_user_id: artifactshareUserId,
      linked_at: now,
    })
    .execute()
}

export function slackOauthCallbackUrl(requestUrl: string | URL): string {
  return new URL('/api/slack/oauth/callback', requestUrl).toString()
}

export function slackNotifyOauthCallbackUrl(requestUrl: string | URL): string {
  return new URL('/api/slack/notify/callback', requestUrl).toString()
}

export async function exchangeSlackOauthCode(
  code: string,
  redirectUri: string,
): Promise<{
  teamId: string
  teamName: string
  botUserId: string
  botToken: string
  botScopes: string
}> {
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) {
    throw new Error('Missing Slack OAuth secrets')
  }

  const body = new URLSearchParams({
    client_id: env.SLACK_CLIENT_ID,
    client_secret: env.SLACK_CLIENT_SECRET,
    code,
    redirect_uri: redirectUri,
  })
  const response = await fetch('https://slack.com/api/oauth.v2.access', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  const result = await readSlackJson(response, slackBotOauthSchema)
  if (!response.ok || result.ok !== true) {
    throw new Error(`Slack OAuth failed: ${result.error ?? response.status}`)
  }
  if (
    !result.team?.id ||
    !result.access_token ||
    !result.bot_user_id ||
    !result.scope
  ) {
    throw new Error('Slack OAuth response missing installation fields')
  }
  return {
    teamId: result.team.id,
    teamName: result.team.name ?? result.team.id,
    botUserId: result.bot_user_id,
    botToken: result.access_token,
    botScopes: normalizeSlackScopes(result.scope),
  }
}

const requiredString = z.string().min(1)

const linkStateSchema = z.object({
  team_id: requiredString,
  slack_user_id: requiredString,
})

function signSlackLinkState(
  payload: z.infer<typeof linkStateSchema>,
  secret = env.SLACK_LINK_STATE_SECRET,
): Promise<string> {
  return signSlackState('link', payload, secret)
}

export async function verifySlackLinkState(
  state: string,
  secret = env.SLACK_LINK_STATE_SECRET,
): Promise<{ team_id: string; slack_user_id: string } | null> {
  const payload = await verifySlackState(state, 'link', linkStateSchema, secret)
  return payload
    ? { team_id: payload.team_id, slack_user_id: payload.slack_user_id }
    : null
}

const installStateSchema = z
  .object({
    admin_user_id: requiredString,
    workspace_id: requiredString,
    connection_id: requiredString.optional(),
    expected_team_id: requiredString.optional(),
  })
  .refine(
    (state) => Boolean(state.connection_id) === Boolean(state.expected_team_id),
  )

export function signSlackInstallState(
  payload: z.infer<typeof installStateSchema>,
  secret = env.SLACK_LINK_STATE_SECRET,
): Promise<string> {
  return signSlackState('install', payload, secret)
}

export async function exchangeSlackWebhookOauthCode(
  code: string,
  redirectUri: string,
) {
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET)
    throw new Error('Missing Slack OAuth secrets')
  const response = await fetch('https://slack.com/api/oauth.v2.access', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.SLACK_CLIENT_ID,
      client_secret: env.SLACK_CLIENT_SECRET,
      code,
      redirect_uri: redirectUri,
    }),
  })
  const result = await readSlackJson(response, slackWebhookOauthSchema)
  const hook = result.incoming_webhook
  if (!response.ok || result.ok !== true)
    throw new Error(`Slack OAuth failed: ${result.error ?? response.status}`)
  if (!hook?.url || !hook.channel_id || !hook.channel || !result.team?.id)
    throw new Error('Slack OAuth response missing incoming webhook')
  return {
    webhookUrl: hook.url,
    channelId: hook.channel_id,
    // incoming_webhook.channel は「#general」のように # 付きで返る。
    // 表示側が # を付けるため、ここで正規化して二重の ## を防ぐ。
    channelName: hook.channel.replace(/^#/, ''),
    configurationUrl: hook.configuration_url ?? null,
    teamId: result.team.id,
    teamName: result.team.name ?? result.team.id,
  }
}

const notifyStateSchema = z.object({
  user_id: requiredString,
  workspace_id: requiredString,
  container_id: requiredString,
})

export function signSlackNotifyState(
  payload: z.infer<typeof notifyStateSchema>,
  secret = env.SLACK_LINK_STATE_SECRET,
): Promise<string> {
  return signSlackState('notify', payload, secret)
}

export async function verifySlackNotifyState(
  state: string,
  secret = env.SLACK_LINK_STATE_SECRET,
): Promise<{
  user_id: string
  workspace_id: string
  container_id: string
  nonce: string
} | null> {
  const payload = await verifySlackState(
    state,
    'notify',
    notifyStateSchema,
    secret,
  )
  return payload
    ? {
        user_id: payload.user_id,
        workspace_id: payload.workspace_id,
        container_id: payload.container_id,
        nonce: payload.nonce,
      }
    : null
}

export interface SlackConnectionListItem {
  id: string
  teamName: string
  installedAt: string
  installedByName: string | null
  needsReauthorization: boolean
}

export async function listWorkspaceSlackConnections(
  db: Db,
  workspaceId: string,
): Promise<SlackConnectionListItem[]> {
  const rows = await db
    .selectFrom('slack_workspaces')
    .leftJoin('users', 'users.id', 'slack_workspaces.installed_by_user_id')
    .select([
      'slack_workspaces.id as id',
      'slack_workspaces.team_name as teamName',
      'slack_workspaces.installed_at as installedAt',
      'slack_workspaces.bot_scopes as botScopes',
      'users.name as userName',
      'users.email as userEmail',
    ])
    .where('slack_workspaces.workspace_id', '=', workspaceId)
    .orderBy('slack_workspaces.installed_at', 'desc')
    .execute()

  return rows.map((row) => ({
    id: row.id,
    teamName: row.teamName,
    installedAt: row.installedAt,
    installedByName: row.userEmail
      ? row.userName?.trim() || row.userEmail
      : null,
    needsReauthorization: !hasSlackBotScope(row.botScopes, 'chat:write'),
  }))
}

export async function getWorkspaceSlackConnection(
  db: Db,
  workspaceId: string,
  connectionId: string,
): Promise<{ id: string; teamId: string } | null> {
  const row = await db
    .selectFrom('slack_workspaces')
    .select(['id', 'team_id'])
    .where('id', '=', connectionId)
    .where('workspace_id', '=', workspaceId)
    .executeTakeFirst()
  return row ? { id: row.id, teamId: row.team_id } : null
}

export async function deleteWorkspaceSlackConnection(
  db: Db,
  actor: { id: string; workspaceId: string },
  connectionId: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceAdmin(db, actor)
  if (authorized.kind !== 'ok') return authorized

  const connection = await db
    .selectFrom('slack_workspaces')
    .select(['id', 'bot_token'])
    .where('id', '=', connectionId)
    .where('workspace_id', '=', actor.workspaceId)
    .executeTakeFirst()
  if (!connection) return { kind: 'not-found' }

  const revoked = await revokeSlackBotToken(connection.bot_token)
  if (!revoked) return { kind: 'external-failed' }

  const result = await db
    .deleteFrom('slack_workspaces')
    .where('id', '=', connectionId)
    .where('workspace_id', '=', actor.workspaceId)
    .executeTakeFirst()

  if (Number(result.numDeletedRows) === 0) {
    return { kind: 'not-found' }
  }
  return { kind: 'ok' }
}

async function revokeSlackBotToken(botToken: string): Promise<boolean> {
  try {
    const response = await fetch('https://slack.com/api/auth.revoke', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${botToken}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({}),
    })
    if (!response.ok) {
      const result = await readSlackJson(response, slackRevokeSchema)
      return (
        result.error === 'invalid_auth' || result.error === 'account_inactive'
      )
    }
    const result = await readSlackJson(response, slackRevokeSchema)
    if (result.ok !== false) return result.revoked === true
    return (
      result.error === 'invalid_auth' || result.error === 'account_inactive'
    )
  } catch (error) {
    logErrorDiagnostic('slack.revoke', error)
    return false
  }
}

export async function verifySlackInstallState(
  state: string,
  secret = env.SLACK_LINK_STATE_SECRET,
): Promise<{
  admin_user_id: string
  workspace_id: string
  connection_id: string | null
  expected_team_id: string | null
} | null> {
  const payload = await verifySlackState(
    state,
    'install',
    installStateSchema,
    secret,
  )
  return payload
    ? {
        admin_user_id: payload.admin_user_id,
        workspace_id: payload.workspace_id,
        connection_id: payload.connection_id ?? null,
        expected_team_id: payload.expected_team_id ?? null,
      }
    : null
}

function extractShareableId(rawUrl: string): string | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length !== 2 || parts[0] !== 'a') return null
  return parts[1] || null
}

async function buildConnectCtaPayload(
  event: SlackLinkSharedEvent,
  requestUrl: string,
): Promise<SlackUnfurlPayload> {
  const url = new URL('/connect/slack', requestUrl)
  url.searchParams.set(
    'state',
    await signSlackLinkState({
      team_id: event.team_id ?? '',
      slack_user_id: event.user,
    }),
  )
  const authUrl = url.toString()
  return {
    channel: event.channel,
    ts: event.message_ts,
    unfurls: {},
    user_auth_required: true,
    user_auth_url: authUrl,
    user_auth_message: MESSAGES[DEFAULT_LOCALE]['slack.connect.text'],
    user_auth_blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: MESSAGES[DEFAULT_LOCALE]['slack.connect.text'],
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: {
              type: 'plain_text',
              text: MESSAGES[DEFAULT_LOCALE]['slack.connect.button'],
            },
            url: authUrl,
            style: 'primary',
          },
        ],
      },
    ],
  }
}

async function getShareableForUnfurl(
  db: Db,
  id: string,
): Promise<ShareableForUnfurl | null> {
  const opened = await openShareable(
    db,
    { shareableId: id, viewerUserId: null, now: new Date().toISOString() },
    (shareable) =>
      shareable
        .innerJoin('versions', 'versions.id', 'shareables.current_version_id')
        .leftJoin('users', 'users.id', 'shareables.owner_user_id')
        .leftJoin(
          'artifact_containers as project_container',
          'project_container.id',
          'shareables.container_id',
        )
        .select([
          'shareables.id',
          'shareables.name',
          'shareables.derived_title',
          'shareables.title_override',
          'shareables.artifact_kind',
          'shareables.visibility',
          'shareables.workspace_id',
          'shareables.owner_user_id',
          'shareables.container_id',
          'project_container.kind as container_kind',
          'project_container.base_visibility as container_base_visibility',
          'project_container.name as container_name',
          'users.email as owner_email',
          'users.name as owner_name',
          'users.locale as owner_locale',
          'shareables.current_version_id',
          'versions.r2_key',
          'versions.created_at',
        ]),
  )
  const row = opened.kind === 'not-found' ? null : opened.shareable
  if (!row?.current_version_id) return null
  return row as ShareableForUnfurl
}

async function resolveSlackUser(
  db: Db,
  client: SlackUnfurlClient,
  teamId: string,
  slackUserId: string,
): Promise<ResolvedSlackUser | null> {
  const linked = await db
    .selectFrom('slack_user_links')
    .innerJoin('users', 'users.id', 'slack_user_links.artifactshare_user_id')
    .select([
      'users.id',
      'users.email',
      'users.email_verified',
      'users.workspace_id as workspaceId',
    ])
    .where('slack_team_id', '=', teamId)
    .where('slack_user_id', '=', slackUserId)
    .executeTakeFirst()
  if (linked) {
    return {
      id: linked.id,
      email: linked.email,
      emailVerified: linked.email_verified === 1,
      workspaceId: linked.workspaceId,
    }
  }

  // users.info がメールを返すのは bot token に users:read.email がある場合だけ。
  // scope が無いと email は null になり Connect CTA に落ちる (token は scope 追加後
  // 再インストールしないと更新されない)。
  const info = await client.usersInfo(slackUserId).catch(() => null)
  if (!info?.ok || !info.email) return null

  // users.email はサインイン時に小文字で保存される (auth.server.ts)。Slack
  // プロフィールのメールは大文字を含み得るので、照合前に小文字へ揃える。
  const user = await db
    .selectFrom('users')
    .select(['id', 'email', 'email_verified', 'workspace_id as workspaceId'])
    .where('email', '=', info.email.toLowerCase())
    .executeTakeFirst()
  return user
    ? {
        id: user.id,
        email: user.email,
        emailVerified: user.email_verified === 1,
        workspaceId: user.workspaceId,
      }
    : null
}

function resolveOwnerName(shareable: ShareableForUnfurl): string {
  const name = shareable.owner_name?.trim()
  if (name) return name
  const email = shareable.owner_email?.trim()
  if (email) {
    const local = email.split('@')[0]?.trim()
    if (local) return local
  }
  return ''
}

const TYPE_ICON: Record<ArtifactKind, 'html' | 'md' | 'site'> = {
  markdown_page: 'md',
  html_page: 'html',
  static_site: 'site',
  spa: 'site',
  workspace_app: 'site',
  pdf: 'md',
  video: 'md',
  skill: 'md',
}

const SLACK_KIND_KEY: Record<ArtifactKind, TKey> = {
  markdown_page: 'slack.kind.markdown_page',
  html_page: 'slack.kind.html_page',
  static_site: 'slack.kind.static_site',
  spa: 'slack.kind.spa',
  workspace_app: 'slack.kind.workspace_app',
  pdf: 'slack.kind.pdf',
  video: 'slack.kind.video',
  skill: 'slack.kind.skill',
}

function slackKindLabel(locale: Locale, kind: ArtifactKind): string {
  return MESSAGES[locale][SLACK_KIND_KEY[kind]]
}

function escapeSlackLinkText(text: string): string {
  let truncated = text
  if (text.length > 150) {
    truncated = text.slice(0, 150)
    const lastUnit = truncated.charCodeAt(truncated.length - 1)
    if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) {
      truncated = truncated.slice(0, -1)
    }
    truncated = `${truncated}…`
  }
  return escapeSlackText(truncated).replaceAll('|', ' ')
}

function buildRichUnfurlPayload(
  event: SlackLinkSharedEvent,
  url: string,
  shareable: ShareableForUnfurl,
  requestUrl: string,
  opts: { excerpt: string | null },
): SlackUnfurlPayload {
  const artifactUrl = new URL(`/a/${shareable.id}`, requestUrl).toString()
  const locale = isSupportedLocale(shareable.owner_locale)
    ? shareable.owner_locale
    : DEFAULT_LOCALE

  const title = displayTitle({
    titleOverride: shareable.title_override,
    derivedTitle: shareable.derived_title,
    name: shareable.name,
  })

  let titleText = `*<${artifactUrl}|${escapeSlackLinkText(title)}>*`
  if (opts.excerpt) {
    titleText += `\n${escapeSlackText(opts.excerpt)}`
  }

  // 種別アイコンは中身を晒さないので全共有範囲で出す。Slack は accessory を
  // 正方形クロップするため、配信 PNG は正方形・中央配置 (docs/brand/file-types/build.sh)。
  const iconUrl = new URL(
    `/file-types/${TYPE_ICON[shareable.artifact_kind]}.png`,
    requestUrl,
  ).toString()

  const titleSection: AnyMessageBlock = {
    type: 'section',
    text: { type: 'mrkdwn', text: titleText },
    accessory: {
      type: 'image' as const,
      image_url: iconUrl,
      alt_text: slackKindLabel(locale, shareable.artifact_kind),
    },
  }

  const ownerName = resolveOwnerName(shareable)
  const metaParts = [
    shareable.container_name ? escapeSlackText(shareable.container_name) : null,
    slackKindLabel(locale, shareable.artifact_kind),
    ownerName ? escapeSlackText(ownerName) : null,
    slackDate(shareable.created_at),
  ].filter((part): part is string => Boolean(part))

  const blocks: AnyMessageBlock[] = [
    {
      type: 'context',
      elements: [
        {
          type: 'image',
          image_url: new URL('/apple-touch-icon.png', requestUrl).toString(),
          alt_text: 'Artifact Share',
        },
        { type: 'mrkdwn', text: 'Artifact Share' },
      ],
    },
    titleSection,
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: metaParts.join(' · ') }],
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: {
            type: 'plain_text',
            text: MESSAGES[locale]['slack.open'],
          },
          url: artifactUrl,
        },
      ],
    },
  ]
  return {
    channel: event.channel,
    ts: event.message_ts,
    unfurls: {
      [url]: {
        fallback: title,
        blocks,
      },
    },
  }
}

function slackDate(iso: string): string {
  const ts = Math.floor(new Date(iso).getTime() / 1000)
  return `<!date^${ts}^{date_short_pretty} {time}|${iso}>`
}

class SlackApiError extends Error {
  constructor(
    method: string,
    readonly code: string,
  ) {
    super(`Slack API ${method} failed: ${code}`)
  }
}

async function slackApi(
  botToken: string,
  method: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${botToken}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(payload),
    signal,
  })
  const result = await readSlackJson(response, slackApiEnvelopeSchema)
  if (!response.ok || result.ok === false) {
    throw new SlackApiError(method, result.error ?? String(response.status))
  }
  return result
}

export async function postSlackDirectMessage(
  botToken: string,
  payload: { channel: string; text: string; blocks: AnyMessageBlock[] },
  timeoutMs = 5_000,
): Promise<void> {
  await slackApi(
    botToken,
    'chat.postMessage',
    payload,
    AbortSignal.timeout(timeoutMs),
  )
}

export async function postSlackWebhook(
  webhookUrl: string,
  text: string,
  // quirk(workerd): fetch throws on redirect 'error'
  options?: { timeoutMs?: number; redirect?: 'follow' | 'manual' },
): Promise<{ ok: true } | { ok: false; status: number }> {
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ text }),
      ...(options?.timeoutMs === undefined
        ? {}
        : { signal: AbortSignal.timeout(options.timeoutMs) }),
      ...(options?.redirect === undefined
        ? {}
        : { redirect: options.redirect }),
    })
    return response.ok ? { ok: true } : { ok: false, status: response.status }
  } catch {
    return { ok: false, status: 0 }
  }
}

const SLACK_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60

export async function verifySlackRequestSignature(
  rawBody: string,
  headers: Headers,
  secret: string,
): Promise<boolean> {
  if (!secret) return false
  const timestamp = headers.get('x-slack-request-timestamp')
  const signature = headers.get('x-slack-signature')
  if (!timestamp || !signature) return false
  const ts = Number(timestamp)
  if (!Number.isFinite(ts)) return false
  if (Math.abs(Date.now() / 1000 - ts) > SLACK_TIMESTAMP_TOLERANCE_SECONDS) {
    return false
  }
  const expected = `v0=${await hmacSha256Hex(`v0:${timestamp}:${rawBody}`, secret)}`
  return constantTimeEqual(signature, expected)
}

async function hmacSha256Hex(value: string, secret: string): Promise<string> {
  const sig = await hmacSha256(secret, value)
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}
