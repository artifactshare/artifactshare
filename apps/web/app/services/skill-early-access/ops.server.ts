import type { Kysely } from 'kysely'
import { lowerEmail } from '~/lib/grant-emails.server'
import { t, type Locale } from '~/lib/i18n'
import type { DB } from '~/types/db'
import {
  applicantLocale,
  decisionEmail,
  labelUseCases,
  planLabel,
  sendDecisionEmail,
  type EmailOutcome,
} from './notifications.server'
import {
  decideEarlyAccessRequest,
  listOpsRequests,
  loadDecisionNotice,
  loadOpsDetail,
  opsTabCounts,
  type OpsDetail,
  type OpsRow,
  type OpsTab,
} from './requests.server'

export const OPS_TABS = [
  'pending',
  'approved',
  'declined',
] as const satisfies OpsTab[]

export const OPS_MOVES = ['approve', 'decline', 'revoke'] as const

type OpsMove = (typeof OPS_MOVES)[number]

const DECISION_OF_MOVE = {
  approve: 'approved',
  decline: 'declined',
  revoke: 'revoked',
} as const satisfies Record<OpsMove, string>

const DAY_MS = 24 * 60 * 60 * 1000
const LATE_BUSINESS_DAYS = 3
const OPS_TIME_ZONE = 'Asia/Tokyo'

const dayKey = new Intl.DateTimeFormat('en-CA', {
  timeZone: OPS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function businessDaysWaiting(fromIso: string, now: Date): number {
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

function declineTemplate(locale: Locale): string {
  return t(locale, 'skillsEarlyAccess.declineTemplate')
}

type OpsViewRow = {
  id: string
  workspaceName: string
  workspaceDomain: string | null
  plan: string
  memberCount: number
  useCases: string
  createdAt: string
  decidedAt: string | null
  waitingBusinessDays: number
  late: boolean
}

type OpsViewDetail = {
  id: string
  status: OpsDetail['status']
  workspaceName: string
  workspaceDomain: string | null
  plan: string
  memberCount: number
  applicant: {
    name: string
    email: string
    role: OpsDetail['applicant']['role']
    locale: Locale
  }
  filesLast30Days: number
  useCases: string
  aiTools: string
  note: string | null
  source: string | null
  declineReason: string | null
  createdAt: string
  decidedAt: string | null
  declineTemplate: string
  declinePreview: { subject: string; text: string }
}

export type OpsView = {
  tab: OpsTab
  counts: Record<OpsTab, number>
  rows: OpsViewRow[]
  detail: OpsViewDetail | null
}

function isOpsTab(status: string): status is OpsTab {
  return (OPS_TABS as readonly string[]).includes(status)
}

function rowView(row: OpsRow, tab: OpsTab, now: Date): OpsViewRow {
  const waitingBusinessDays = businessDaysWaiting(row.createdAt, now)
  return {
    id: row.id,
    workspaceName: row.workspaceName,
    workspaceDomain: row.workspaceDomain,
    plan: planLabel(row.plan),
    memberCount: row.memberCount,
    useCases: labelUseCases('ja', row.useCases),
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
    waitingBusinessDays,
    late: tab === 'pending' && waitingBusinessDays >= LATE_BUSINESS_DAYS,
  }
}

function detailView(
  detail: OpsDetail,
  now: Date,
  origin: string,
): OpsViewDetail {
  const locale = applicantLocale(detail.applicant.locale)
  const template = declineTemplate(locale)
  return {
    id: detail.id,
    status: detail.status,
    workspaceName: detail.workspaceName,
    workspaceDomain: detail.workspaceDomain,
    plan: planLabel(detail.plan),
    memberCount: detail.memberCount,
    applicant: {
      name: detail.applicant.name?.trim() || detail.applicant.email,
      email: detail.applicant.email,
      role: detail.applicant.role,
      locale,
    },
    filesLast30Days: detail.filesLast30Days,
    useCases: labelUseCases('ja', detail.useCases),
    aiTools: detail.aiTools
      .map((tool) => t('ja', `skillsEarlyAccess.aiTool.${tool}`))
      .join('、'),
    note: detail.note,
    source: detail.source,
    declineReason: detail.declineReason,
    createdAt: detail.createdAt,
    decidedAt: detail.decidedAt,
    declineTemplate: template,
    declinePreview: decisionEmail(
      {
        status: 'declined',
        workspaceName: detail.workspaceName,
        applicantName: detail.applicant.name,
        applicantEmail: detail.applicant.email,
        applicantLocale: detail.applicant.locale,
        decidedAt: now.toISOString(),
        declineReason: template,
      },
      origin,
    ),
  }
}

export async function loadOpsView(
  db: Kysely<DB>,
  input: { tab: OpsTab; id: string | null },
  now: Date,
  origin: string,
): Promise<OpsView> {
  const detail = input.id ? await loadOpsDetail(db, input.id, now) : null
  const tab = detail && isOpsTab(detail.status) ? detail.status : input.tab
  const [counts, rows] = await Promise.all([
    opsTabCounts(db),
    listOpsRequests(db, tab),
  ])
  return {
    tab,
    counts,
    rows: rows.map((row) => rowView(row, tab, now)),
    detail: detail ? detailView(detail, now, origin) : null,
  }
}

export type OpsDecision =
  | { kind: 'approved' | 'declined'; email: EmailOutcome }
  | { kind: 'revoked' | 'stale' | 'reason-required' | 'unknown-operator' }

async function operatorUserId(
  db: Kysely<DB>,
  email: string,
): Promise<string | null> {
  const row = await db
    .selectFrom('users')
    .select('id')
    .where(lowerEmail('email'), '=', email.trim().toLowerCase())
    .where('kind', '=', 'human')
    .where('email_verified', '=', 1)
    .executeTakeFirst()
  return row?.id ?? null
}

export async function decideAsOperator(
  db: Kysely<DB>,
  input: {
    id: string
    move: OpsMove
    reason: string
    operatorEmail: string
  },
  delivery: { email: SendEmail | undefined; origin: string },
  now: Date,
): Promise<OpsDecision> {
  const opsUserId = await operatorUserId(db, input.operatorEmail)
  if (!opsUserId) return { kind: 'unknown-operator' }
  const decision = DECISION_OF_MOVE[input.move]
  if (decision === 'declined' && input.reason.trim() === '')
    return { kind: 'reason-required' }
  const decided = await decideEarlyAccessRequest(db, {
    requestId: input.id,
    decision,
    opsUserId,
    declineReason: input.reason,
    now,
  })
  if (!decided) return { kind: 'stale' }
  if (decision === 'revoked') return { kind: 'revoked' }
  const notice = await loadDecisionNotice(db, input.id)
  if (!notice) return { kind: 'stale' }
  return {
    kind: decision,
    email: await sendDecisionEmail(delivery.email, notice, delivery.origin),
  }
}
