import { nanoid } from 'nanoid'
import { escapeSlackText } from '../app/lib/slack-escape'

const OCCURRENCE_PREFIX = 'ops-alerts/occurrence'
const DIGEST_THROUGH_KEY = 'ops-alerts/digest-through'
const OCCURRENCE_TTL_SECONDS = 30 * 86_400
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DIGEST_SETTLE_MS = 5 * MINUTE_MS
const DIGEST_MAX_MS = 7 * 24 * HOUR_MS
const DETAIL_LIMIT = 200
const LISTED_DETAILS = 5

const OCCURRENCE_KINDS = {
  'internal-error': {
    label: '内部エラー',
    spike: { count: 5, minutes: 60 },
    next: '直前の本番反映が原因でないかを確かめ、Cloudflare のログで同じパスのエラーを調べてください。',
  },
  'server-error': {
    label: '5xx エラー',
    spike: { count: 5, minutes: 5 },
    next: 'サイトが開けるかを確かめ、Cloudflare のログで同じパスのエラーを調べてください。',
  },
  'request-failed': {
    label: '処理の異常終了',
    spike: { count: 5, minutes: 60 },
    next: 'CPU 時間やメモリの上限に達していないかを、Cloudflare のログで調べてください。',
  },
  'display-failed': {
    label: 'ファイル表示の失敗',
    spike: { count: 5, minutes: 60 },
    next: '内訳のファイルを開いて、表示されるかを確かめてください。',
  },
  'auth-unavailable': {
    label: 'ログイン確認の無応答',
    spike: { count: 5, minutes: 60 },
    next: 'ログインできるかを確かめ、D1 の障害情報を調べてください。',
  },
  'cron-failed': {
    label: '定期処理の失敗',
    spike: { count: 2, minutes: 15 },
    next: 'Cloudflare のログで、失敗した定期処理のエラーを調べてください。',
  },
} as const satisfies Record<
  string,
  {
    label: string
    spike: { count: number; minutes: number }
    next: string
  }
>

export type OccurrenceKind = keyof typeof OCCURRENCE_KINDS

export type Occurrence = { kind: OccurrenceKind; detail: string }

export type OccurrenceSpike = {
  kind: OccurrenceKind
  label: string
  count: number
  minutes: number
  details: string
  next: string
}

export async function recordOccurrence(
  state: KVNamespace,
  { kind, detail }: Occurrence,
  now: number,
): Promise<void> {
  await state.put(
    `${OCCURRENCE_PREFIX}/${new Date(now).toISOString()}/${kind}/${nanoid()}`,
    '',
    {
      expirationTtl: OCCURRENCE_TTL_SECONDS,
      metadata: { detail: [...detail].slice(0, DETAIL_LIMIT).join('') },
    },
  )
}

export async function occurrenceSpike(
  state: KVNamespace,
  kind: OccurrenceKind,
  now: number,
): Promise<OccurrenceSpike | null> {
  const { label, spike, next } = OCCURRENCE_KINDS[kind]
  const recent = (
    await occurrencesBetween(state, now - spike.minutes * MINUTE_MS, now + 1)
  ).filter((occurrence) => occurrence.kind === kind)
  if (recent.length < spike.count) return null
  return {
    kind,
    label,
    count: recent.length,
    minutes: spike.minutes,
    details: detailCounts(recent),
    next,
  }
}

export async function sendOccurrenceDigest(
  state: KVNamespace,
  scheduledTime: number,
  send: (text: string) => Promise<void>,
): Promise<void> {
  const end = scheduledTime - DIGEST_SETTLE_MS
  const through = Date.parse((await state.get(DIGEST_THROUGH_KEY)) ?? '')
  const start = Math.max(through || 0, end - DIGEST_MAX_MS)
  const occurrences = await occurrencesBetween(state, start, end)
  if (occurrences.length > 0) await send(digestText(occurrences, start, end))
  await state.put(DIGEST_THROUGH_KEY, new Date(end).toISOString())
}

function digestText(
  occurrences: Occurrence[],
  start: number,
  end: number,
): string {
  const lines = Object.entries(OCCURRENCE_KINDS).flatMap(
    ([kind, { label }]) => {
      const matching = occurrences.filter(
        (occurrence) => occurrence.kind === kind,
      )
      return matching.length > 0
        ? [`• ${label}: ${matching.length} 件（${detailCounts(matching)}）`]
        : []
    },
  )
  return [
    '*Artifact Share の 1 日のまとめ*',
    `${japanTime(start)} から ${japanTime(end)} までの記録です。急ぎの対応は要りません。`,
    ...lines,
    '同じ項目が何日も続くときは、原因を調べてください。詳しいログは Cloudflare に 7 日間残ります。',
  ].join('\n')
}

function detailCounts(occurrences: Occurrence[]): string {
  const counts = new Map<string, number>()
  for (const { detail } of occurrences)
    counts.set(detail, (counts.get(detail) ?? 0) + 1)
  const sorted = [...counts].sort(([, a], [, b]) => b - a)
  const listed = sorted
    .slice(0, LISTED_DETAILS)
    .map(([detail, count]) => `${escapeSlackText(detail)} ${count} 件`)
    .join('、')
  const rest = sorted.length - LISTED_DETAILS
  return rest > 0 ? `${listed}、ほか ${rest} 種類` : listed
}

const japanTimeFormat = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function japanTime(time: number): string {
  return japanTimeFormat.format(time)
}

async function occurrencesBetween(
  state: KVNamespace,
  start: number,
  end: number,
): Promise<Occurrence[]> {
  const hours: string[] = []
  for (
    let hour = Math.floor(start / HOUR_MS) * HOUR_MS;
    hour < end;
    hour += HOUR_MS
  )
    hours.push(new Date(hour).toISOString().slice(0, 13))
  const keys = (
    await Promise.all(
      hours.map((hour) => listKeys(state, `${OCCURRENCE_PREFIX}/${hour}`)),
    )
  ).flat()
  return keys.flatMap(({ name, metadata }) => {
    const [at, kind] = name.slice(OCCURRENCE_PREFIX.length + 1).split('/')
    const time = Date.parse(at ?? '')
    return time >= start && time < end && isOccurrenceKind(kind)
      ? [{ kind, detail: metadata?.detail ?? '不明' }]
      : []
  })
}

async function listKeys(state: KVNamespace, prefix: string) {
  const keys: KVNamespaceListKey<{ detail: string }>[] = []
  let cursor: string | undefined
  do {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each page needs the cursor of the page before it.
    const page = await state.list<{ detail: string }>({ prefix, cursor })
    keys.push(...page.keys)
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
  return keys
}

function isOccurrenceKind(kind: string | undefined): kind is OccurrenceKind {
  return kind !== undefined && Object.hasOwn(OCCURRENCE_KINDS, kind)
}
