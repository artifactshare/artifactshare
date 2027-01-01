type AlertEnv = {
  ALERT_STATE: KVNamespace
  APP_ENV: string
  SLACK_ALERT_WEBHOOK_URL?: string
  LINK_OPS_ACTION_SECRET?: string
}

type SlackBlock = {
  type: 'section'
  text: {
    type: 'mrkdwn'
    text: string
  }
}

type Alert = {
  key: string
  title: string
  summary: string
  fields: string[]
  next: string
  cooldownSeconds: number | null
}
import {
  isSandboxArtifactId,
  isSandboxBlockFailureType,
  isUtcIsoMilliseconds,
} from '../app/lib/sandbox-block-report'
import {
  isLinkReportReason,
  type LinkReportReason,
} from '../app/lib/link-report'
import { linkOpsUrl, signLinkOpsToken } from '../app/lib/link-ops-token'
import { nanoid } from 'nanoid'
import { escapeSlackText } from '../app/lib/slack-escape'
import {
  workerLogDetails,
  type WorkerLogContract,
} from '../app/lib/worker-log-contract'
import { APEX_HOST, apexManageUrl, linkViewerUrl } from '../app/lib/hosts'
import {
  occurrenceSpike,
  recordOccurrence,
  sendOccurrenceDigest,
  type Occurrence,
} from './alert-occurrences'

const alertPrefix = 'ops-alerts'
const immediateCooldownSeconds = 300
const spikeCooldownSeconds = 6 * 3600
const slackFailureBackoffSeconds = 60
const frequentCron = '*/5 * * * *'
const connectionLostMessage = 'Network connection lost.'
const clientDisconnectOutcomes = ['canceled', 'responseStreamDisconnected']

const linkReportReasonLabels: Record<LinkReportReason, string> = {
  phishing: 'フィッシング',
  malware: 'マルウェア',
  impersonation: 'なりすまし',
  other: 'その他',
}

const linkAbuseTriggerLabels: Record<LinkAbuseJudgmentLog['trigger'], string> =
  {
    view_spike: '閲覧の急増',
    ad_click: '広告などのパラメータが付いた URL からの閲覧',
    publish_burst: '短時間に多くのリンクを公開',
    manual: '手動での依頼',
  }

export default {
  async tail(events, env) {
    // cooldown 判定の KV read-modify-write が順序依存のため sequential が仕様。
    for (const event of events) {
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const alert = await alertFromTrace(event, env)
        if (alert) {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await sendAlertWithCooldown(alert, env)
        } else {
          const occurrence = occurrenceFromTrace(event)
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          if (occurrence) await handleOccurrence(occurrence, env)
        }
      } catch {
        console.error('slack_alert_event_failed', {
          worker: safeScriptName(event),
          outcome: escapeSlackText(event.outcome),
        })
      }
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const migrationWait = workspaceMigrationWaitFromLogs(event)
        if (migrationWait) {
          await sendAlertWithCooldown(
            {
              key: `workspace-migration-wait:${migrationWait.revision}`,
              title: 'ワークスペースの移行が確認待ちです',
              summary: '運用者が確認するまで、移行は進みません。',
              fields: [],
              next: '運用ダッシュボードで移行の内容を確かめてください。',
              cooldownSeconds: null,
            },
            env,
          )
        }
      } catch {
        console.error('slack_alert_event_failed', {
          worker: safeScriptName(event),
          outcome: escapeSlackText(event.outcome),
        })
      }
    }
  },
  async scheduled(controller, env) {
    await sendOccurrenceDigest(
      env.ALERT_STATE,
      controller.scheduledTime,
      async (text) => {
        if (!env.SLACK_ALERT_WEBHOOK_URL)
          throw new Error('slack_alert_webhook_missing')
        const response = await postToSlack(env.SLACK_ALERT_WEBHOOK_URL, {
          title: 'Artifact Share の 1 日のまとめ',
          body: text,
        })
        if (!response.ok)
          throw new Error(`slack_digest_failed_${response.status}`)
      },
    )
  },
} satisfies ExportedHandler<AlertEnv>

async function alertFromTrace(
  item: TraceItem,
  env: AlertEnv,
): Promise<Alert | null> {
  const scheduled = scheduledEvent(item)
  if (scheduled && item.outcome !== 'ok' && scheduled.cron !== frequentCron) {
    return {
      key: `cron:${safeScriptName(item)}:${scheduled.cron}`,
      title: '毎日の定期処理が失敗しました',
      summary: '次に動くのは翌日です。',
      fields: [
        `定期処理: ${escapeSlackText(scheduled.cron)}（UTC）`,
        `予定時刻: ${new Date(scheduled.scheduledTime).toISOString()}`,
        `結果: ${escapeSlackText(item.outcome)}`,
      ],
      next: 'Cloudflare のログで、この時刻のエラーを調べてください。',
      cooldownSeconds: immediateCooldownSeconds,
    }
  }

  const linkReport = linkReportFromLogs(item)
  if (linkReport)
    return {
      key: `link-report:${linkReport.shareableId}`,
      title: '共有リンクが通報されました',
      summary: '閲覧した人が、共有中のファイルを通報しました。',
      fields: [
        `ファイル: ${escapeSlackText(linkReport.shareableId)}`,
        `ワークスペース: ${escapeSlackText(linkReport.workspaceId)}`,
        `通報の理由: ${linkReportReasonLabels[linkReport.reason]}`,
        `共有リンク: ${escapeSlackText(linkReport.viewerUrl)}`,
      ],
      next: '共有リンクの内容を確かめ、問題があれば共有を止めてください。',
      cooldownSeconds: immediateCooldownSeconds,
    }
  const linkSuspension = linkSuspensionFromLogs(item)
  if (linkSuspension)
    return {
      key: `link-suspension:${linkSuspension.shareableId}:${linkSuspension.action}`,
      title:
        linkSuspension.action === 'suspend'
          ? '共有を止めました'
          : '共有を再開しました',
      summary:
        linkSuspension.action === 'suspend'
          ? '運用者がリンクの共有を止めました。'
          : '運用者がリンクの共有を再開しました。',
      fields: [
        `ファイル: ${escapeSlackText(linkSuspension.shareableId)}`,
        `ワークスペース: ${escapeSlackText(linkSuspension.workspaceId)}`,
        `所有者へのメール: ${linkSuspension.ownerNotice}`,
      ],
      next: '所有者へのメール送信に失敗していたら、直接連絡してください。',
      cooldownSeconds: immediateCooldownSeconds,
    }
  const linkAppeal = linkAppealFromLogs(item)
  if (linkAppeal) {
    const actionUrl = await linkOpsActionUrl(linkAppeal, env)
    return {
      key: `link-appeal:${linkAppeal.shareableId}`,
      title: '共有の再開依頼が届いています',
      summary: '停止中の共有リンクの所有者から、再開の依頼が届きました。',
      fields: [
        `ファイル: <${linkAppeal.manageUrl}|${escapeSlackText(linkAppeal.shareableId)}>`,
        `ワークスペース: ${escapeSlackText(linkAppeal.workspaceId)}`,
        `所有者の説明: ${escapeSlackText(linkAppeal.message)}`,
        ...(actionUrl ? [`操作: <${actionUrl}|共有を再開する>`] : []),
      ],
      next: '説明とファイルの内容を確かめ、問題がなければ共有を再開してください。',
      cooldownSeconds: immediateCooldownSeconds,
    }
  }
  const linkAbuseJudgment = actionableLinkAbuseJudgmentFromLogs(item)
  if (linkAbuseJudgment) {
    const artifactUrl = linkViewerUrl(true, linkAbuseJudgment.shareableId, 0)
    const actionUrl = await linkOpsActionUrl(linkAbuseJudgment, env)
    const listedTargets = linkAbuseJudgment.externalTargets.slice(0, 10)
    const remainingTargets = linkAbuseJudgment.externalTargets.length - 10
    return {
      key: `link-abuse:${linkAbuseJudgment.shareableId}:${linkAbuseJudgment.risk}`,
      title:
        linkAbuseJudgment.reason === 'judgment_failed'
          ? '共有リンクの自動チェックに失敗しました'
          : '共有リンクに不正利用の疑いがあります',
      summary: '公開範囲は変えていません。',
      fields: [
        `危険度: ${linkAbuseJudgment.risk === 'high' ? '高' : '中'}`,
        `チェックのきっかけ: ${linkAbuseTriggerLabels[linkAbuseJudgment.trigger]}`,
        `理由: ${escapeSlackText(truncateCodePoints(linkAbuseJudgment.reason, 300))}`,
        `なりすましの疑いがあるブランド: ${escapeSlackText(linkAbuseJudgment.impersonatedBrand ?? 'なし')}`,
        `外部への誘導先: ${listedTargets.length > 0 ? `${escapeSlackText(truncateCodePoints(listedTargets.join(', '), 500))}${remainingTargets > 0 ? `、ほか ${remainingTargets} 件` : ''}` : 'なし'}`,
        `共有リンク: <${artifactUrl}|匿名で開く>`,
        `管理: <${linkAbuseJudgment.manageUrl}|公開範囲を変える>`,
        ...(actionUrl
          ? [`操作: <${actionUrl}|共有を止める、または再開する>`]
          : []),
      ],
      next: '共有リンクの内容を確かめ、問題があれば共有を止めてください。',
      cooldownSeconds: immediateCooldownSeconds,
    }
  }

  return null
}

function occurrenceFromTrace(item: TraceItem): Occurrence | null {
  const scheduled = scheduledEvent(item)
  if (scheduled && item.outcome !== 'ok')
    return { kind: 'cron-failed', detail: scheduled.cron }

  const fetchInfo = fetchEvent(item)
  const path = fetchInfo ? safePath(fetchInfo.request.url) : '画面以外の処理'

  const exceptions = item.exceptions.filter(
    (exception) =>
      item.outcome !== 'ok' || exception.message !== connectionLostMessage,
  )
  if (exceptions.length > 0)
    return {
      kind: 'internal-error',
      detail: `${path} ${exceptionSummary(exceptions)}`,
    }

  const sandboxReport = sandboxBlockReportFromLogs(item)
  if (sandboxReport)
    return {
      kind: 'display-failed',
      detail: `${sandboxReport.artifactId} ${sandboxReport.failureType}`,
    }

  const authHang = authHangFromLogs(item)
  if (authHang)
    return {
      kind: 'auth-unavailable',
      detail: `${authHang.route}（初期化${authHang.initReady ? '済み' : '前'}）`,
    }

  const status = fetchInfo?.response?.status
  if (status && status >= 500)
    return { kind: 'server-error', detail: `${path} ${status}` }

  if (
    fetchInfo &&
    item.outcome !== 'ok' &&
    !clientDisconnectOutcomes.includes(item.outcome)
  )
    return { kind: 'request-failed', detail: `${path} ${item.outcome}` }
  return null
}

async function handleOccurrence(
  occurrence: Occurrence,
  env: AlertEnv,
): Promise<void> {
  const now = Date.now()
  await recordOccurrence(env.ALERT_STATE, occurrence, now)
  const key = `spike:${occurrence.kind}`
  if (await isQuiet(key, env)) return
  const spike = await occurrenceSpike(env.ALERT_STATE, occurrence.kind, now)
  if (!spike) return
  await sendAlertWithCooldown(
    {
      key,
      title: `${spike.label}が続いています`,
      summary: `直近 ${spike.minutes} 分で ${spike.count} 件ありました。`,
      fields: [`内訳: ${spike.details}`],
      next: spike.next,
      cooldownSeconds: spikeCooldownSeconds,
    },
    env,
  )
}

async function isQuiet(key: string, env: AlertEnv): Promise<boolean> {
  const marks = await Promise.all([
    env.ALERT_STATE.get(cooldownKey(key)),
    env.ALERT_STATE.get(failureBackoffKey(key)),
  ])
  return marks.some((mark) => mark !== null)
}

function cooldownKey(key: string): string {
  return `${alertPrefix}/cooldown/${key}`
}

function failureBackoffKey(key: string): string {
  return `${alertPrefix}/slack-failure/${key}`
}

async function sendAlertWithCooldown(
  alert: Alert,
  env: AlertEnv,
): Promise<void> {
  if (!env.SLACK_ALERT_WEBHOOK_URL) {
    console.error('slack_alert_webhook_missing', {
      alert: alert.key,
      appEnv: env.APP_ENV,
    })
    return
  }

  if (await isQuiet(alert.key, env)) return

  try {
    const response = await postToSlack(env.SLACK_ALERT_WEBHOOK_URL, {
      title: `${alert.title}: ${alert.summary}`,
      body: alertText(alert),
    })
    if (response.ok) {
      await env.ALERT_STATE.put(
        cooldownKey(alert.key),
        new Date().toISOString(),
        alert.cooldownSeconds === null
          ? undefined
          : { expirationTtl: alert.cooldownSeconds },
      )
      return
    }
    console.error('slack_alert_webhook_failed', {
      alert: alert.key,
      status: response.status,
    })
  } catch {
    console.error('slack_alert_webhook_failed', { alert: alert.key })
  }
  await env.ALERT_STATE.put(
    failureBackoffKey(alert.key),
    new Date().toISOString(),
    {
      expirationTtl: slackFailureBackoffSeconds,
    },
  )
}

function alertText(alert: Alert): string {
  return [
    `*${escapeSlackText(alert.title)}*`,
    escapeSlackText(alert.summary),
    ...alert.fields.map((field) => `• ${field}`),
    `*次にすること:* ${escapeSlackText(alert.next)}`,
  ].join('\n')
}

function postToSlack(
  webhookUrl: string,
  { title, body }: { title: string; body: string },
): Promise<Response> {
  const blocks: SlackBlock[] = [
    { type: 'section', text: { type: 'mrkdwn', text: body } },
  ]
  return fetch(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: title, blocks }),
  })
}

function authHangFromLogs(
  item: TraceItem,
): { route: string; initReady: boolean } | null {
  for (const raw of workerLogDetails(item.logs, 'artifactshare_auth_hang'))
    return {
      route: String(raw.route ?? '不明'),
      initReady: raw.initReady === true,
    }
  return null
}

function sandboxBlockReportFromLogs(
  item: TraceItem,
): { artifactId: string; failureType: string; confirmedAt: string } | null {
  for (const raw of workerLogDetails(
    item.logs,
    'artifactshare_sandbox_block_report',
  )) {
    if (
      Object.keys(raw).sort().join(',') !== 'artifactId,confirmedAt,failureType'
    )
      continue
    if (!isSandboxArtifactId(raw.artifactId)) continue
    if (!isSandboxBlockFailureType(raw.failureType)) continue
    if (!isUtcIsoMilliseconds(raw.confirmedAt)) continue
    return {
      artifactId: raw.artifactId,
      failureType: raw.failureType,
      confirmedAt: raw.confirmedAt,
    }
  }
  return null
}

function linkReportFromLogs(item: TraceItem): {
  shareableId: string
  workspaceId: string
  reason: LinkReportReason
  viewerUrl: string
} | null {
  for (const raw of workerLogDetails(item.logs, 'artifactshare_link_report')) {
    if (
      Object.keys(raw).sort().join(',') !==
      'reason,shareableId,viewerUrl,workspaceId'
    )
      continue
    if (!isSandboxArtifactId(raw.shareableId)) continue
    if (
      typeof raw.workspaceId !== 'string' ||
      !/^[A-Za-z0-9_-]{21}$/.test(raw.workspaceId)
    )
      continue
    if (!isLinkReportReason(raw.reason)) continue
    if (raw.viewerUrl !== linkViewerUrl(true, raw.shareableId, 0)) continue
    return {
      shareableId: raw.shareableId,
      workspaceId: raw.workspaceId,
      reason: raw.reason,
      viewerUrl: raw.viewerUrl,
    }
  }
  return null
}

function workspaceMigrationWaitFromLogs(
  item: TraceItem,
): { revision: number } | null {
  for (const raw of workerLogDetails(
    item.logs,
    'artifactshare_workspace_migration_wait',
  )) {
    if (Object.keys(raw).join(',') !== 'revision') continue
    if (
      typeof raw.revision !== 'number' ||
      !Number.isInteger(raw.revision) ||
      raw.revision < 1
    )
      continue
    return { revision: raw.revision }
  }
  return null
}

function fetchEvent(item: TraceItem): TraceItemFetchEventInfo | null {
  return item.event && 'request' in item.event ? item.event : null
}

function scheduledEvent(item: TraceItem): TraceItemScheduledEventInfo | null {
  return item.event && 'cron' in item.event ? item.event : null
}

function safeScriptName(item: TraceItem): string {
  return escapeSlackText(item.scriptName ?? 'unknown-worker')
}

function safePath(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    return url.pathname || '/'
  } catch {
    return 'unknown-path'
  }
}

function exceptionSummary(exceptions: TraceException[]): string {
  const names = exceptions
    .map((exception) => exception.name || 'Error')
    .slice(0, 3)
  const suffix =
    exceptions.length > names.length
      ? ` +${exceptions.length - names.length}`
      : ''
  return `${names.join(', ')}${suffix}`
}

function linkSuspensionFromLogs(item: TraceItem): {
  action: 'suspend' | 'resume'
  shareableId: string
  workspaceId: string
  ownerNotice: string
} | null {
  for (const raw of workerLogDetails(
    item.logs,
    'artifactshare_link_suspension',
  )) {
    if (
      Object.keys(raw).sort().join(',') !==
      'action,notifications,shareableId,source,workspaceId'
    )
      continue
    if (raw.action !== 'suspend' && raw.action !== 'resume') continue
    if (!parseLinkOpsSource(raw.source)) continue
    const counts = notificationCounts(raw.notifications)
    if (!counts) continue
    const ownerNotice = `送信 ${counts.sent} 件、失敗 ${counts.failed} 件、対象外 ${counts.skipped} 件`
    if (!isSandboxArtifactId(raw.shareableId)) continue
    if (
      typeof raw.workspaceId !== 'string' ||
      !/^[A-Za-z0-9_-]{21}$/.test(raw.workspaceId)
    )
      continue
    return {
      action: raw.action,
      shareableId: raw.shareableId,
      workspaceId: raw.workspaceId,
      ownerNotice,
    }
  }
  return null
}

function linkAppealFromLogs(item: TraceItem): {
  shareableId: string
  workspaceId: string
  manageUrl: string
  message: string
  source: LinkOpsSource
} | null {
  for (const raw of workerLogDetails(item.logs, 'artifactshare_link_appeal')) {
    if (
      Object.keys(raw).sort().join(',') !==
      'manageUrl,message,shareableId,source,workspaceId'
    )
      continue
    if (!isSandboxArtifactId(raw.shareableId)) continue
    if (
      typeof raw.workspaceId !== 'string' ||
      !/^[A-Za-z0-9_-]{21}$/.test(raw.workspaceId)
    )
      continue
    if (raw.manageUrl !== apexManageUrl(raw.shareableId)) continue
    if (typeof raw.message !== 'string' || Array.from(raw.message).length > 300)
      continue
    const source = parseLinkOpsSource(raw.source, 'appeal')
    if (!source) continue
    return {
      shareableId: raw.shareableId,
      workspaceId: raw.workspaceId,
      manageUrl: raw.manageUrl,
      message: raw.message,
      source,
    }
  }
  return null
}

type LinkAbuseJudgmentLog =
  WorkerLogContract['artifactshare_link_abuse_judgment']
type ActionableLinkAbuseRisk = Exclude<LinkAbuseJudgmentLog['risk'], 'low'>

function actionableLinkAbuseJudgmentFromLogs(item: TraceItem): {
  shareableId: string
  trigger: LinkAbuseJudgmentLog['trigger']
  risk: ActionableLinkAbuseRisk
  reason: string
  impersonatedBrand: string | null
  externalTargets: string[]
  manageUrl: string
  source: LinkOpsSource
} | null {
  for (const raw of workerLogDetails(
    item.logs,
    'artifactshare_link_abuse_judgment',
  )) {
    if (
      Object.keys(raw).sort().join(',') !==
      'externalTargets,impersonatedBrand,manageUrl,reason,risk,shareableId,source,trigger,workspaceId'
    )
      continue
    if (!isSandboxArtifactId(raw.shareableId)) continue
    if (
      !['view_spike', 'ad_click', 'publish_burst', 'manual'].includes(
        String(raw.trigger),
      )
    )
      continue
    if (!['medium', 'high'].includes(String(raw.risk))) continue
    if (
      typeof raw.reason !== 'string' ||
      raw.reason.length < 1 ||
      raw.reason.length > 500
    )
      continue
    if (
      raw.impersonatedBrand !== null &&
      (typeof raw.impersonatedBrand !== 'string' ||
        raw.impersonatedBrand.length > 100)
    )
      continue
    if (
      !Array.isArray(raw.externalTargets) ||
      raw.externalTargets.length > 50 ||
      !raw.externalTargets.every(isSafeHostname)
    )
      continue
    const expectedManageUrl = apexManageUrl(raw.shareableId)
    if (raw.manageUrl !== expectedManageUrl) continue
    const source = parseLinkOpsSource(raw.source, 'judgment')
    if (!source) continue
    if (typeof raw.workspaceId !== 'string' || raw.workspaceId.length === 0)
      continue
    return {
      shareableId: raw.shareableId,
      trigger: raw.trigger as LinkAbuseJudgmentLog['trigger'],
      risk: raw.risk as ActionableLinkAbuseRisk,
      reason: raw.reason,
      impersonatedBrand: raw.impersonatedBrand as string | null,
      externalTargets: raw.externalTargets,
      manageUrl: raw.manageUrl,
      source,
    }
  }
  return null
}

type LinkOpsSource = { kind: 'judgment' | 'appeal'; id: string }

function parseLinkOpsSource(
  value: unknown,
  expectedKind?: LinkOpsSource['kind'],
): LinkOpsSource | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (Object.keys(raw).sort().join(',') !== 'id,kind') return null
  if (
    (raw.kind !== 'judgment' && raw.kind !== 'appeal') ||
    (expectedKind && raw.kind !== expectedKind)
  )
    return null
  if (typeof raw.id !== 'string' || raw.id.length < 1 || raw.id.length > 128)
    return null
  return { kind: raw.kind, id: raw.id }
}

function notificationCounts(
  value: unknown,
): { sent: number; failed: number; skipped: number } | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (Object.keys(raw).sort().join(',') !== 'failed,sent,skipped') return null
  if (
    !['sent', 'failed', 'skipped'].every(
      (key) => Number.isSafeInteger(raw[key]) && Number(raw[key]) >= 0,
    )
  )
    return null
  return {
    sent: Number(raw.sent),
    failed: Number(raw.failed),
    skipped: Number(raw.skipped),
  }
}

async function linkOpsActionUrl(
  input: { shareableId: string; source: LinkOpsSource | null },
  env: AlertEnv,
): Promise<string | null> {
  if (
    env.APP_ENV !== 'production' ||
    !env.LINK_OPS_ACTION_SECRET ||
    !input.source
  )
    return null
  return linkOpsUrl(
    `https://${APEX_HOST}`,
    input.shareableId,
    await signLinkOpsToken(
      {
        shareableId: input.shareableId,
        credentialId: nanoid(24),
        source: input.source,
      },
      env.LINK_OPS_ACTION_SECRET,
    ),
  )
}

function isSafeHostname(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 253)
    return false
  try {
    const url = new URL(`https://${value}`)
    return url.hostname === value && url.pathname === '/'
  } catch {
    return false
  }
}

function truncateCodePoints(value: string, limit: number): string {
  return [...value].slice(0, limit).join('')
}
