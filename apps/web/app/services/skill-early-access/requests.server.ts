import { sql, type Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import type { BillingPlan } from '~/lib/billing-prices'
import { batchRows, runD1BatchWithResults } from '~/lib/d1-batch.server'
import {
  EARLY_ACCESS_AI_TOOLS,
  EARLY_ACCESS_NOTE_MAX,
  EARLY_ACCESS_USE_CASES,
  type EarlyAccessAiTool,
  type EarlyAccessFormErrors,
  type EarlyAccessUseCase,
} from '~/lib/skill-early-access'
import { activeWorkspaceAdminSql } from '~/modules/access'
import type { DB } from '~/types/db'

type EarlyAccessStatus = DB['skill_early_access_requests']['status']

const TRANSITIONS = {
  pending: ['approved', 'declined', 'withdrawn'],
  approved: ['revoked'],
  declined: [],
  withdrawn: [],
  revoked: [],
} as const satisfies Record<EarlyAccessStatus, readonly EarlyAccessStatus[]>

type Decision = Exclude<EarlyAccessStatus, 'pending'>

function sourcesOf(to: Decision): EarlyAccessStatus[] {
  return (Object.keys(TRANSITIONS) as EarlyAccessStatus[]).filter((from) =>
    (TRANSITIONS[from] as readonly EarlyAccessStatus[]).includes(to),
  )
}

const SKILLS_FLAG = 'skills'
const REAPPLY_AFTER_MS = 7 * 24 * 60 * 60 * 1000
const NOTE_RETENTION_MS = 180 * 24 * 60 * 60 * 1000
const SUBMIT_LIMIT_PER_HOUR = 5
const HOUR_MS = 60 * 60 * 1000
const SOURCE_PATTERN = /^[a-z0-9-]{1,64}$/

export type EarlyAccessForm = {
  workspaceId: string
  useCases: EarlyAccessUseCase[]
  aiTools: EarlyAccessAiTool[]
  note: string | null
}

export type EarlyAccessFormParse =
  | { ok: true; form: EarlyAccessForm }
  | { ok: false; errors: EarlyAccessFormErrors }

type Decided = { decidedAt: string; decidedByUserId: string | null }

type EarlyAccessRequest = {
  id: string
  workspaceId: string
  requestedByUserId: string
  useCases: EarlyAccessUseCase[]
  aiTools: EarlyAccessAiTool[]
  note: string | null
  source: string | null
  createdAt: string
  updatedAt: string
} & (
  | { status: 'pending' }
  | ({ status: 'approved' | 'withdrawn' | 'revoked' } & Decided)
  | ({ status: 'declined'; declineReason: string } & Decided)
)

type WorkspaceRole = 'owner' | 'admin' | 'member'

export type ApplicantWorkspace = {
  id: string
  name: string
  role: WorkspaceRole
  plan: BillingPlan
  memberCount: number
  request: EarlyAccessRequest | null
  requesterLocale: string | null
}

export type SubmitResult =
  | { kind: 'created'; requestId: string }
  | { kind: 'updated'; requestId: string }
  | { kind: 'not-allowed' }
  | { kind: 'already-approved' }
  | { kind: 'cooling-down'; reapplyAt: string }
  | { kind: 'rate-limited'; retryAt: string }

export type OpsTab = 'pending' | 'approved' | 'declined'

export type OpsRow = {
  id: string
  status: EarlyAccessStatus
  workspaceId: string
  workspaceName: string
  workspaceDomain: string | null
  plan: BillingPlan
  memberCount: number
  useCases: EarlyAccessUseCase[]
  createdAt: string
  decidedAt: string | null
}

export type OpsDetail = OpsRow & {
  applicant: {
    name: string | null
    email: string
    role: WorkspaceRole | null
    locale: string | null
  }
  aiTools: EarlyAccessAiTool[]
  note: string | null
  source: string | null
  declineReason: string | null
  filesLast30Days: number
}

export type DecisionNotice = {
  status: 'approved' | 'declined'
  workspaceName: string
  applicantName: string | null
  applicantEmail: string
  applicantLocale: string | null
  decidedAt: string
  declineReason: string | null
}

function pickAll(form: FormData, name: string): string[] {
  return form
    .getAll(name)
    .filter((value): value is string => typeof value === 'string')
}

function knownValues<T extends string>(
  values: string[],
  known: readonly T[],
): T[] | null {
  const knownSet = new Set<string>(known)
  if (!values.every((value) => knownSet.has(value))) return null
  const chosen = new Set(values)
  return known.filter((value) => chosen.has(value))
}

export function parseEarlyAccessForm(form: FormData): EarlyAccessFormParse {
  const errors: EarlyAccessFormErrors = {}
  const workspaceId = form.get('workspaceId')
  if (typeof workspaceId !== 'string' || workspaceId.trim() === '')
    errors.workspaceId = 'required'
  const useCaseValues = pickAll(form, 'useCases')
  const useCases = knownValues(useCaseValues, EARLY_ACCESS_USE_CASES)
  if (useCases === null) errors.useCases = 'invalid'
  else if (useCases.length === 0) errors.useCases = 'required'
  const aiToolValues = pickAll(form, 'aiTools')
  const aiTools = knownValues(aiToolValues, EARLY_ACCESS_AI_TOOLS)
  if (aiTools === null) errors.aiTools = 'invalid'
  else if (aiTools.length === 0) errors.aiTools = 'required'
  const rawNote = form.get('note')
  const note = typeof rawNote === 'string' ? rawNote.trim() : ''
  if ([...note].length > EARLY_ACCESS_NOTE_MAX) errors.note = 'too-long'
  if (
    Object.keys(errors).length > 0 ||
    typeof workspaceId !== 'string' ||
    !useCases ||
    !aiTools
  )
    return { ok: false, errors }
  return {
    ok: true,
    form: {
      workspaceId: workspaceId.trim(),
      useCases,
      aiTools,
      note: note === '' ? null : note,
    },
  }
}

export function parseSource(value: string | null): string | null {
  return value && SOURCE_PATTERN.test(value) ? value : null
}

export function reapplyAt(decidedAt: string): string {
  return new Date(Date.parse(decidedAt) + REAPPLY_AFTER_MS).toISOString()
}

function parseList<T extends string>(json: string, known: readonly T[]): T[] {
  try {
    const parsed: unknown = JSON.parse(json)
    if (!Array.isArray(parsed)) return []
    const chosen = new Set<unknown>(parsed)
    return known.filter((value) => chosen.has(value))
  } catch {
    return []
  }
}

type RequestRow = DB['skill_early_access_requests']

function toRequest(row: RequestRow): EarlyAccessRequest {
  const base = {
    id: row.id,
    workspaceId: row.workspace_id,
    requestedByUserId: row.requested_by_user_id,
    useCases: parseList(row.use_cases, EARLY_ACCESS_USE_CASES),
    aiTools: parseList(row.ai_tools, EARLY_ACCESS_AI_TOOLS),
    note: row.note,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (row.status === 'pending' || row.decided_at === null)
    return { ...base, status: 'pending' }
  const decided = {
    decidedAt: row.decided_at,
    decidedByUserId: row.decided_by_user_id,
  }
  if (row.status === 'declined')
    return {
      ...base,
      ...decided,
      status: 'declined',
      declineReason: row.decline_reason ?? '',
    }
  return { ...base, ...decided, status: row.status }
}

function memberCountSql(workspaceRef: string) {
  return sql<number>`(SELECT COUNT(*) FROM workspace_members wm_count WHERE wm_count.workspace_id = ${sql.ref(workspaceRef)} AND wm_count.status = 'active')`
}

function latestRequestIdSql(workspaceRef: string) {
  return sql<
    string | null
  >`(SELECT r.id FROM skill_early_access_requests r WHERE r.workspace_id = ${sql.ref(workspaceRef)} ORDER BY CASE WHEN r.status IN ('pending', 'approved') THEN 0 ELSE 1 END, r.created_at DESC, r.id DESC LIMIT 1)`
}

export async function loadApplicantWorkspaces(
  db: Kysely<DB>,
  userId: string,
): Promise<ApplicantWorkspace[]> {
  const rows = await db
    .selectFrom('workspace_members as m')
    .innerJoin('workspaces as w', 'w.id', 'm.workspace_id')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .where('m.user_id', '=', userId)
    .where('m.status', '=', 'active')
    .where('u.kind', '=', 'human')
    .select([
      'w.id',
      'w.name',
      'w.plan',
      'm.role',
      memberCountSql('w.id').as('member_count'),
      latestRequestIdSql('w.id').as('request_id'),
    ])
    .orderBy(
      sql`CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END`,
    )
    .orderBy('w.name')
    .execute()
  const requestIds = rows
    .map((row) => row.request_id)
    .filter((id): id is string => id !== null)
  const requests =
    requestIds.length === 0
      ? []
      : await db
          .selectFrom('skill_early_access_requests as r')
          .leftJoin('users as ru', 'ru.id', 'r.requested_by_user_id')
          .selectAll('r')
          .select('ru.locale as requester_locale')
          .where('r.id', 'in', requestIds)
          .execute()
  const byId = new Map(requests.map((row) => [row.id, row]))
  return rows.map((row) => {
    const request = row.request_id ? byId.get(row.request_id) : undefined
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      plan: row.plan,
      memberCount: Number(row.member_count),
      request: request ? toRequest(request) : null,
      requesterLocale: request?.requester_locale ?? null,
    }
  })
}

export async function loadWorkspaceManagers(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<Array<{ name: string; role: 'owner' | 'admin' }>> {
  const rows = await db
    .selectFrom('workspace_members as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .where('m.workspace_id', '=', workspaceId)
    .where('m.status', '=', 'active')
    .where('m.role', 'in', ['owner', 'admin'])
    .where('u.kind', '=', 'human')
    .select(['u.name', 'u.email', 'm.role'])
    .orderBy(sql`CASE m.role WHEN 'owner' THEN 0 ELSE 1 END`)
    .orderBy('u.name')
    .limit(6)
    .execute()
  return rows.map((row) => ({
    name: row.name?.trim() || row.email,
    role: row.role === 'owner' ? 'owner' : 'admin',
  }))
}

async function admitSubmission(
  db: Kysely<DB>,
  userId: string,
  now: number,
): Promise<{ ok: true } | { ok: false; retryAt: string }> {
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS
  const admitted = await db
    .insertInto('skill_early_access_submit_windows')
    .values({ user_id: userId, hour_start: hour, admissions: 1 })
    .onConflict((oc) =>
      oc
        .column('user_id')
        .doUpdateSet({
          hour_start: sql<number>`MAX(skill_early_access_submit_windows.hour_start, ${hour})`,
          admissions: sql<number>`CASE WHEN skill_early_access_submit_windows.hour_start < ${hour} THEN 1 ELSE skill_early_access_submit_windows.admissions + 1 END`,
        })
        .where((eb) =>
          eb.or([
            eb('skill_early_access_submit_windows.hour_start', '<', hour),
            eb(
              'skill_early_access_submit_windows.admissions',
              '<',
              SUBMIT_LIMIT_PER_HOUR,
            ),
          ]),
        ),
    )
    .returning('admissions')
    .executeTakeFirst()
  if (admitted) return { ok: true }
  return { ok: false, retryAt: new Date(hour + HOUR_MS).toISOString() }
}

export async function submitEarlyAccessRequest(
  db: Kysely<DB>,
  input: {
    userId: string
    form: EarlyAccessForm
    source: string | null
    now: Date
  },
): Promise<SubmitResult> {
  const { userId, form } = input
  const nowIso = input.now.toISOString()
  const manager = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', userId)
    .where('kind', '=', 'human')
    .where(activeWorkspaceAdminSql({ workspaceId: form.workspaceId, userId }))
    .executeTakeFirst()
  if (!manager) return { kind: 'not-allowed' }
  const admission = await admitSubmission(db, userId, input.now.getTime())
  if (!admission.ok) return { kind: 'rate-limited', retryAt: admission.retryAt }
  const fields = {
    use_cases: JSON.stringify(form.useCases),
    ai_tools: JSON.stringify(form.aiTools),
    note: form.note,
  }
  const updated = await db
    .updateTable('skill_early_access_requests')
    .set({ ...fields, requested_by_user_id: userId, updated_at: nowIso })
    .where('workspace_id', '=', form.workspaceId)
    .where('status', '=', 'pending')
    .returning('id')
    .executeTakeFirst()
  if (updated) return { kind: 'updated', requestId: updated.id }
  const latest = await db
    .selectFrom('skill_early_access_requests')
    .select(['status', 'decided_at'])
    .where('workspace_id', '=', form.workspaceId)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst()
  if (latest?.status === 'approved') return { kind: 'already-approved' }
  if (latest?.status === 'declined' && latest.decided_at) {
    const until = reapplyAt(latest.decided_at)
    if (until > nowIso) return { kind: 'cooling-down', reapplyAt: until }
  }
  const id = nanoid()
  const inserted = await db
    .insertInto('skill_early_access_requests')
    .values({
      id,
      workspace_id: form.workspaceId,
      requested_by_user_id: userId,
      ...fields,
      source: input.source,
      status: 'pending',
      created_at: nowIso,
      updated_at: nowIso,
    })
    .onConflict((oc) => oc.doNothing())
    .returning('id')
    .executeTakeFirst()
  if (inserted) return { kind: 'created', requestId: inserted.id }
  const open = await db
    .selectFrom('skill_early_access_requests')
    .select(['id', 'status'])
    .where('workspace_id', '=', form.workspaceId)
    .where('status', 'in', ['pending', 'approved'])
    .executeTakeFirst()
  return open?.status === 'pending'
    ? { kind: 'updated', requestId: open.id }
    : { kind: 'already-approved' }
}

export async function withdrawEarlyAccessRequest(
  db: Kysely<DB>,
  input: { userId: string; requestId: string; now: Date },
): Promise<boolean> {
  const nowIso = input.now.toISOString()
  const row = await db
    .updateTable('skill_early_access_requests')
    .set({
      status: 'withdrawn',
      decided_by_user_id: input.userId,
      decided_at: nowIso,
      updated_at: nowIso,
    })
    .where('id', '=', input.requestId)
    .where('status', 'in', sourcesOf('withdrawn'))
    .where(
      activeWorkspaceAdminSql({
        workspaceId: sql.ref('skill_early_access_requests.workspace_id'),
        userId: input.userId,
      }),
    )
    .returning('id')
    .executeTakeFirst()
  return row !== undefined
}

export async function pendingRequestCount(db: Kysely<DB>): Promise<number> {
  const row = await db
    .selectFrom('skill_early_access_requests')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('status', '=', 'pending')
    .executeTakeFirst()
  return Number(row?.n ?? 0)
}

export async function opsTabCounts(
  db: Kysely<DB>,
): Promise<Record<OpsTab, number>> {
  const rows = await db
    .selectFrom('skill_early_access_requests')
    .select(['status', (eb) => eb.fn.countAll<number>().as('n')])
    .where('status', 'in', ['pending', 'approved', 'declined'])
    .groupBy('status')
    .execute()
  const counts: Record<OpsTab, number> = {
    pending: 0,
    approved: 0,
    declined: 0,
  }
  for (const row of rows)
    if (row.status in counts) counts[row.status as OpsTab] = Number(row.n)
  return counts
}

function opsRowsQuery(db: Kysely<DB>) {
  return db
    .selectFrom('skill_early_access_requests as r')
    .innerJoin('workspaces as w', 'w.id', 'r.workspace_id')
    .select([
      'r.id',
      'r.status',
      'r.workspace_id',
      'r.use_cases',
      'r.created_at',
      'r.decided_at',
      'w.name as workspace_name',
      'w.plan',
      sql<string | null>`COALESCE(w.hd, w.email_domain)`.as('workspace_domain'),
      memberCountSql('w.id').as('member_count'),
    ])
}

type OpsRowSource = Awaited<
  ReturnType<ReturnType<typeof opsRowsQuery>['executeTakeFirstOrThrow']>
>

function toOpsRow(row: OpsRowSource): OpsRow {
  return {
    id: row.id,
    status: row.status,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    workspaceDomain: row.workspace_domain,
    plan: row.plan,
    memberCount: Number(row.member_count),
    useCases: parseList(row.use_cases, EARLY_ACCESS_USE_CASES),
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  }
}

export async function listOpsRequests(
  db: Kysely<DB>,
  tab: OpsTab,
): Promise<OpsRow[]> {
  const query = opsRowsQuery(db).where('r.status', '=', tab)
  const ordered =
    tab === 'pending'
      ? query.orderBy('r.created_at', 'asc')
      : query.orderBy('r.decided_at', 'desc')
  const rows = await ordered.orderBy('r.id').limit(200).execute()
  return rows.map(toOpsRow)
}

export async function loadOpsDetail(
  db: Kysely<DB>,
  requestId: string,
  now: Date,
): Promise<OpsDetail | null> {
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
  const row = await opsRowsQuery(db)
    .innerJoin('users as u', 'u.id', 'r.requested_by_user_id')
    .leftJoin('workspace_members as m', (join) =>
      join
        .onRef('m.workspace_id', '=', 'r.workspace_id')
        .onRef('m.user_id', '=', 'r.requested_by_user_id')
        .on('m.status', '=', 'active'),
    )
    .select([
      'r.ai_tools',
      'r.note',
      'r.source',
      'r.decline_reason',
      'u.name as applicant_name',
      'u.email as applicant_email',
      'u.locale as applicant_locale',
      'm.role as applicant_role',
      sql<number>`(SELECT COUNT(*) FROM activities a WHERE a.workspace_id = r.workspace_id AND a.type = 'artifact_created' AND a.created_at >= ${since.toISOString()})`.as(
        'files_last_30_days',
      ),
    ])
    .where('r.id', '=', requestId)
    .executeTakeFirst()
  if (!row) return null
  return {
    ...toOpsRow(row),
    applicant: {
      name: row.applicant_name,
      email: row.applicant_email,
      role: row.applicant_role,
      locale: row.applicant_locale,
    },
    aiTools: parseList(row.ai_tools, EARLY_ACCESS_AI_TOOLS),
    note: row.note,
    source: row.source,
    declineReason: row.decline_reason,
    filesLast30Days: Number(row.files_last_30_days),
  }
}

export async function decideEarlyAccessRequest(
  db: Kysely<DB>,
  input: {
    requestId: string
    decision: 'approved' | 'declined' | 'revoked'
    opsUserId: string
    declineReason?: string
    now: Date
  },
): Promise<boolean> {
  const nowIso = input.now.toISOString()
  const reason = input.declineReason?.trim() ?? ''
  if (input.decision === 'declined' && reason === '') return false
  const transition = db
    .updateTable('skill_early_access_requests')
    .set({
      status: input.decision,
      decline_reason: input.decision === 'declined' ? reason : null,
      decided_by_user_id: input.opsUserId,
      decided_at: nowIso,
      updated_at: nowIso,
    })
    .where('id', '=', input.requestId)
    .where('status', 'in', sourcesOf(input.decision))
    .returning('id')
  const decidedRow = db
    .selectFrom('skill_early_access_requests')
    .select('workspace_id')
    .where('id', '=', input.requestId)
    .where('status', '=', input.decision)
    .where('decided_at', '=', nowIso)
  const grantChange =
    input.decision === 'approved'
      ? db
          .insertInto('workspace_feature_grants')
          .columns(['workspace_id', 'flag', 'granted_by_user_id', 'granted_at'])
          .expression(
            decidedRow.select((eb) => [
              eb.val(SKILLS_FLAG).as('flag'),
              eb.val(input.opsUserId).as('granted_by_user_id'),
              eb.val(nowIso).as('granted_at'),
            ]),
          )
          .onConflict((oc) => oc.columns(['workspace_id', 'flag']).doNothing())
      : input.decision === 'revoked'
        ? db
            .deleteFrom('workspace_feature_grants')
            .where('flag', '=', SKILLS_FLAG)
            .where('workspace_id', 'in', decidedRow)
        : null
  const [transitioned] = await runD1BatchWithResults(
    db,
    transition,
    ...(grantChange ? [grantChange] : []),
  )
  return batchRows<{ id: string }>(transitioned).length > 0
}

export async function loadDecisionNotice(
  db: Kysely<DB>,
  requestId: string,
): Promise<DecisionNotice | null> {
  const row = await db
    .selectFrom('skill_early_access_requests as r')
    .innerJoin('workspaces as w', 'w.id', 'r.workspace_id')
    .innerJoin('users as u', 'u.id', 'r.requested_by_user_id')
    .select([
      'r.status',
      'r.decided_at',
      'r.decline_reason',
      'w.name as workspace_name',
      'u.name',
      'u.email',
      'u.locale',
    ])
    .where('r.id', '=', requestId)
    .where('r.status', 'in', ['approved', 'declined'])
    .executeTakeFirst()
  if (!row?.decided_at) return null
  return {
    status: row.status === 'approved' ? 'approved' : 'declined',
    workspaceName: row.workspace_name,
    applicantName: row.name,
    applicantEmail: row.email,
    applicantLocale: row.locale,
    decidedAt: row.decided_at,
    declineReason: row.decline_reason,
  }
}

export async function purgeDecidedNotes(
  db: Kysely<DB>,
  now: Date,
): Promise<void> {
  const cutoff = new Date(now.getTime() - NOTE_RETENTION_MS).toISOString()
  await db
    .updateTable('skill_early_access_requests')
    .set({ note: null })
    .where('note', 'is not', null)
    .where('decided_at', '<', cutoff)
    .execute()
}
