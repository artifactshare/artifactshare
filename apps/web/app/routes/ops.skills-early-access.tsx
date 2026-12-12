import { env } from 'cloudflare:workers'
import { Form, Link, useLoaderData } from 'react-router'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { methodNotAllowed } from '~/lib/api-errors'
import { t } from '~/lib/i18n'
import { EARLY_ACCESS_OPS_PATH } from '~/lib/skill-early-access'
import { cn } from '~/lib/utils'
import { userContext } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  applicantLocale,
  decisionEmail,
  planLabel,
  sendDecisionEmail,
  labelUseCases,
} from '~/services/skill-early-access/notifications.server'
import {
  decideEarlyAccessRequest,
  listOpsRequests,
  loadDecisionNotice,
  loadOpsDetail,
  opsTabCounts,
  type OpsDetail,
  type OpsTab,
} from '~/services/skill-early-access/requests.server'
import type { Route } from './+types/ops.skills-early-access'

const NO_STORE = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
} as const

const TABS = ['pending', 'approved', 'declined'] as const satisfies OpsTab[]
const CONFIRMS = ['approve', 'decline', 'revoke'] as const
const DAY_MS = 24 * 60 * 60 * 1000
const LATE_BUSINESS_DAYS = 3
const OPS_TIME_ZONE = 'Asia/Tokyo'

const ROLE_LABEL = {
  owner: '所有者',
  admin: '管理者',
  member: 'メンバー',
} as const

function notFound() {
  return new Response('Not found', { status: 404, headers: NO_STORE })
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  )
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

async function opsUserId(
  context: Route.LoaderArgs['context'] | Route.ActionArgs['context'],
): Promise<string | null> {
  const user = context.get(userContext)
  if (!user || user.kind !== 'human' || !user.emailVerified) return null
  const allowed = (env.OPS_EMAIL_SHA256S ?? '')
    .split(',')
    .map((hash) => hash.trim().toLowerCase())
    .filter((hash) => hash !== '')
  if (allowed.length === 0) return null
  const hash = await sha256Hex(user.email.trim().toLowerCase())
  return allowed.includes(hash) ? user.id : null
}

const dayKey = new Intl.DateTimeFormat('en-CA', {
  timeZone: OPS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function businessDaysWaiting(fromIso: string, now: Date): number {
  let day = Date.parse(`${dayKey.format(new Date(fromIso))}T00:00:00Z`)
  const end = Date.parse(`${dayKey.format(now)}T00:00:00Z`)
  let count = 0
  while (day < end) {
    day += DAY_MS
    const weekday = new Date(day).getUTCDay()
    if (weekday !== 0 && weekday !== 6) count += 1
  }
  return count
}

const dateTime = new Intl.DateTimeFormat('ja-JP', {
  timeZone: OPS_TIME_ZONE,
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export async function loader({ url, context }: Route.LoaderArgs) {
  if (!(await opsUserId(context))) throw notFound()
  const tab =
    TABS.find((x) => x === url.searchParams.get('status')) ?? 'pending'
  const confirm =
    CONFIRMS.find((x) => x === url.searchParams.get('confirm')) ?? null
  const id = url.searchParams.get('id')
  const now = new Date()
  const db = createDb()
  const [counts, rows, detail] = await Promise.all([
    opsTabCounts(db),
    listOpsRequests(db, tab),
    id ? loadOpsDetail(db, id, now) : Promise.resolve(null),
  ])
  const declineReason = detail
    ? t(
        applicantLocale(detail.applicant.locale),
        'skillsEarlyAccess.declineTemplate',
      )
    : ''
  return {
    tab:
      detail && TABS.includes(detail.status as OpsTab)
        ? (detail.status as OpsTab)
        : tab,
    counts,
    rows: rows.map((row) => {
      const waited = businessDaysWaiting(row.createdAt, now)
      const late = tab === 'pending' && waited >= LATE_BUSINESS_DAYS
      return {
        id: row.id,
        workspaceName: row.workspaceName,
        workspaceDomain: row.workspaceDomain,
        plan: planLabel(row.plan),
        memberCount: row.memberCount,
        useCases: labelUseCases('ja', row.useCases),
        waited:
          waited === 0 ? '当日' : `${waited} 営業日${late ? '・目安超過' : ''}`,
        late,
        decidedAt: row.decidedAt
          ? dateTime.format(new Date(row.decidedAt))
          : null,
      }
    }),
    detail: detail ? detailView(detail) : null,
    confirm: detail ? confirm : null,
    declineReason,
    declinePreview:
      detail && confirm === 'decline'
        ? decisionEmail(
            {
              status: 'declined',
              workspaceName: detail.workspaceName,
              applicantName: detail.applicant.name,
              applicantEmail: detail.applicant.email,
              applicantLocale: detail.applicant.locale,
              decidedAt: now.toISOString(),
              declineReason,
            },
            env.BETTER_AUTH_URL || url.origin,
          )
        : null,
    done: doneText(url.searchParams.get('done')),
  }
}

function detailView(detail: OpsDetail) {
  return {
    id: detail.id,
    status: detail.status,
    workspaceName: detail.workspaceName,
    plan: planLabel(detail.plan),
    memberCount: detail.memberCount,
    applicant: `${detail.applicant.name?.trim() || detail.applicant.email}${
      detail.applicant.role ? `（${ROLE_LABEL[detail.applicant.role]}）` : ''
    }`,
    applicantName: detail.applicant.name?.trim() || detail.applicant.email,
    applicantLocale: applicantLocale(detail.applicant.locale),
    filesLast30Days: detail.filesLast30Days,
    useCases: labelUseCases('ja', detail.useCases),
    aiTools: detail.aiTools
      .map((tool) => t('ja', `skillsEarlyAccess.aiTool.${tool}`))
      .join('、'),
    note: detail.note,
    source: detail.source,
    declineReason: detail.declineReason,
    createdAt: dateTime.format(new Date(detail.createdAt)),
    decidedAt: detail.decidedAt
      ? dateTime.format(new Date(detail.decidedAt))
      : null,
  }
}

const DONE_TEXT = new Map<string, string>([
  ['approved', '承認しました / Approved'],
  ['declined', '見送りました / Declined'],
  ['revoked', '無効に戻しました / Revoked'],
  ['stale', 'すでに状態が変わっています / Already changed'],
])
const EMAIL_TEXT = new Map<string, string>([
  ['sent', 'メールを送りました / email sent'],
  [
    'skipped',
    'メールは送っていません（送信未設定） / no email (delivery not configured)',
  ],
  ['failed', 'メールを送れませんでした（ログ参照） / email failed (see logs)'],
])

function doneText(done: string | null): string | null {
  if (!done) return null
  const [kind, email] = done.split(':')
  const base = DONE_TEXT.get(kind ?? '')
  if (!base) return null
  const mail = email ? EMAIL_TEXT.get(email) : undefined
  return mail ? `${base}. ${mail}.` : base
}

export async function action({ request, url, context }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const userId = await opsUserId(context)
  if (!userId) throw notFound()
  const form = await request.formData()
  const id = String(form.get('id') ?? '')
  const move = String(form.get('move') ?? '')
  const decision =
    move === 'approve'
      ? ('approved' as const)
      : move === 'decline'
        ? ('declined' as const)
        : move === 'revoke'
          ? ('revoked' as const)
          : null
  if (!id || !decision) throw notFound()
  const db = createDb()
  const decided = await decideEarlyAccessRequest(db, {
    requestId: id,
    decision,
    opsUserId: userId,
    declineReason: String(form.get('reason') ?? ''),
    now: new Date(),
  })
  let done: string = decided ? decision : 'stale'
  if (decided && decision !== 'revoked') {
    const notice = await loadDecisionNotice(db, id)
    if (notice)
      done += `:${await sendDecisionEmail(env.EMAIL, notice, env.BETTER_AUTH_URL || url.origin)}`
  }
  const back = new URL(EARLY_ACCESS_OPS_PATH, url.origin)
  back.searchParams.set('id', id)
  back.searchParams.set('done', done)
  return new Response(null, {
    status: 303,
    headers: { Location: back.pathname + back.search, ...NO_STORE },
  })
}

export function headers() {
  return NO_STORE
}

export function meta() {
  return [
    { title: 'スキル先行利用の申し込み · Artifact Share' },
    { name: 'robots', content: 'noindex' },
  ]
}

const TAB_LABEL: Record<OpsTab, string> = {
  pending: '確認待ち',
  approved: '承認済み',
  declined: '見送り',
}

type LoaderData = ReturnType<typeof useLoaderData<typeof loader>>

export default function SkillsEarlyAccessOpsPage() {
  const data = useLoaderData<typeof loader>()
  return (
    <main className="text-foreground mx-auto max-w-6xl space-y-4 p-6 text-sm max-sm:p-4">
      <h1 className="text-lg font-semibold">
        スキル先行利用の申し込み / Skills early access
      </h1>
      {data.done ? (
        <p className="border-l-2 pl-3" role="status">
          {data.done}
        </p>
      ) : null}
      <nav
        aria-label="状態 / Status"
        className="border-border flex gap-1 border-b"
      >
        {TABS.map((tab) => (
          <Link
            key={tab}
            to={`?status=${tab}`}
            aria-current={tab === data.tab ? 'page' : undefined}
            className="text-muted-foreground aria-[current=page]:border-foreground aria-[current=page]:text-foreground -mb-px border-b-2 border-transparent px-3 py-2 tabular-nums no-underline aria-[current=page]:font-semibold"
          >
            {TAB_LABEL[tab]} {data.counts[tab]}
          </Link>
        ))}
      </nav>
      <div className="border-border grid overflow-hidden rounded-lg border lg:grid-cols-[1fr_22.5rem]">
        <RequestTable data={data} />
        {data.detail ? <Detail data={data} detail={data.detail} /> : null}
      </div>
    </main>
  )
}

function RequestTable({ data }: { data: LoaderData }) {
  if (data.rows.length === 0)
    return (
      <p className="text-muted-foreground p-4">
        申し込みはありません / No applications
      </p>
    )
  return (
    <table className="w-full border-collapse self-start tabular-nums">
      <thead>
        <tr className="text-muted-foreground border-border border-b text-left text-xs">
          <th className="px-3 py-2.5 font-medium">ワークスペース</th>
          <th className="px-3 py-2.5 font-medium max-md:hidden">
            プラン・人数
          </th>
          <th className="px-3 py-2.5 font-medium">使い道</th>
          <th className="px-3 py-2.5 font-medium">
            {data.tab === 'pending' ? '待ち' : '決定'}
          </th>
        </tr>
      </thead>
      <tbody>
        {data.rows.map((row) => {
          const selected = row.id === data.detail?.id
          return (
            <tr
              key={row.id}
              className={cn(
                'border-divider border-b align-top',
                selected && 'bg-link-soft',
              )}
            >
              <td className="px-3 py-3">
                <Link
                  to={`?status=${data.tab}&id=${encodeURIComponent(row.id)}`}
                  aria-current={selected ? 'true' : undefined}
                  className="font-medium text-inherit no-underline hover:underline"
                >
                  {row.workspaceName}
                </Link>
                {row.workspaceDomain ? (
                  <span className="text-muted-foreground block text-xs">
                    {row.workspaceDomain}
                  </span>
                ) : null}
              </td>
              <td className="px-3 py-3 whitespace-nowrap max-md:hidden">
                <Badge variant="muted">{row.plan}</Badge> {row.memberCount} 人
              </td>
              <td className="px-3 py-3">{row.useCases}</td>
              <td
                className={cn(
                  'px-3 py-3 whitespace-nowrap',
                  row.late && 'text-warning font-medium',
                )}
              >
                {data.tab === 'pending' ? row.waited : row.decidedAt}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function Detail({
  data,
  detail,
}: {
  data: LoaderData
  detail: NonNullable<LoaderData['detail']>
}) {
  const here = `?status=${data.tab}&id=${encodeURIComponent(detail.id)}`
  return (
    <aside
      aria-label="詳細 / Detail"
      className="border-border bg-surface-warm grid content-start gap-4 border-t p-5 lg:border-t-0 lg:border-l"
    >
      <h2 className="text-base font-semibold">{detail.workspaceName}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1.5">
        <dt className="text-muted-foreground">申し込んだ人</dt>
        <dd>{detail.applicant}</dd>
        <dt className="text-muted-foreground">プラン</dt>
        <dd>
          {detail.plan}・{detail.memberCount} 人
        </dd>
        <dt className="text-muted-foreground">作ったファイル</dt>
        <dd>直近 30 日で {detail.filesLast30Days} 件</dd>
        <dt className="text-muted-foreground">使い道</dt>
        <dd>{detail.useCases}</dd>
        <dt className="text-muted-foreground">AI</dt>
        <dd>{detail.aiTools}</dd>
        <dt className="text-muted-foreground">申し込み</dt>
        <dd>
          {detail.createdAt}
          {detail.source ? `（${detail.source}）` : ''}
        </dd>
        {detail.decidedAt ? (
          <>
            <dt className="text-muted-foreground">決定</dt>
            <dd>{detail.decidedAt}</dd>
          </>
        ) : null}
        {detail.declineReason ? (
          <>
            <dt className="text-muted-foreground">理由</dt>
            <dd>{detail.declineReason}</dd>
          </>
        ) : null}
      </dl>
      {detail.note ? (
        <blockquote className="text-muted-foreground border-border border-l-2 pl-3 whitespace-pre-wrap">
          {detail.note}
        </blockquote>
      ) : null}
      {detail.status === 'pending' && data.confirm === null ? (
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link to={`${here}&confirm=approve`}>承認する…</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to={`${here}&confirm=decline`}>見送る…</Link>
          </Button>
        </div>
      ) : null}
      {detail.status === 'approved' && data.confirm === null ? (
        <div>
          <Button asChild variant="outline">
            <Link to={`${here}&confirm=revoke`}>無効に戻す…</Link>
          </Button>
        </div>
      ) : null}
      {data.confirm &&
      (data.confirm === 'revoke'
        ? detail.status === 'approved'
        : detail.status === 'pending') ? (
        <Confirm data={data} detail={detail} move={data.confirm} here={here} />
      ) : null}
    </aside>
  )
}

type DetailView = NonNullable<LoaderData['detail']>
type Move = (typeof CONFIRMS)[number]

const CONFIRM_COPY: Record<
  Move,
  {
    question: (detail: DetailView) => string
    consequence: (detail: DetailView) => string
    submit: string
    variant: 'default' | 'outline' | 'destructive'
  }
> = {
  approve: {
    question: (d) => `${d.workspaceName}でスキルを有効にしますか？`,
    consequence: (d) =>
      `${d.memberCount} 人が使えるようになり、${d.applicantName}さんにメールが届きます。あとから無効に戻せます。`,
    submit: '有効にしてメールを送る',
    variant: 'default',
  },
  decline: {
    question: (d) => `${d.workspaceName}の申し込みを見送りますか？`,
    consequence: (d) =>
      `${d.applicantName}さんに、理由ともう一度申し込める日を書いたメールが届きます（${d.applicantLocale === 'ja' ? '日本語' : 'English'}）。`,
    submit: '見送ってメールを送る',
    variant: 'outline',
  },
  revoke: {
    question: (d) => `${d.workspaceName}でスキルを無効に戻しますか？`,
    consequence: () =>
      'ワークスペースのスキルはすぐに使えなくなります。メールは送りません。',
    submit: '無効に戻す',
    variant: 'destructive',
  },
}

function Confirm({
  data,
  detail,
  move,
  here,
}: {
  data: LoaderData
  detail: DetailView
  move: Move
  here: string
}) {
  const copy = CONFIRM_COPY[move]
  return (
    <Form
      method="post"
      aria-label="確認 / Confirm"
      className="border-border-strong bg-background grid gap-3 rounded-lg border p-4 shadow-md"
    >
      <input type="hidden" name="id" value={detail.id} />
      <input type="hidden" name="move" value={move} />
      <p className="font-semibold">{copy.question(detail)}</p>
      <p className="text-muted-foreground">{copy.consequence(detail)}</p>
      {move === 'decline' ? (
        <DeclineReason
          reason={data.declineReason}
          preview={data.declinePreview}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant={copy.variant}>
          {copy.submit}
        </Button>
        <Button asChild size="sm" variant="ghost">
          <Link to={here}>キャンセル</Link>
        </Button>
      </div>
    </Form>
  )
}

function DeclineReason({
  reason,
  preview,
}: {
  reason: string
  preview: LoaderData['declinePreview']
}) {
  return (
    <>
      <label className="grid gap-1">
        <span>理由（メールに載ります） / Reason (sent to the applicant)</span>
        <textarea
          name="reason"
          required
          maxLength={1000}
          rows={4}
          defaultValue={reason}
          className="border-input bg-background rounded-md border p-2"
        />
      </label>
      {preview ? (
        <details>
          <summary className="cursor-pointer">
            届くメールの見本 / Email preview
          </summary>
          <p className="mt-2 font-semibold">{preview.subject}</p>
          <pre className="text-muted-foreground font-sans text-xs whitespace-pre-wrap">
            {preview.text}
          </pre>
        </details>
      ) : null}
    </>
  )
}
