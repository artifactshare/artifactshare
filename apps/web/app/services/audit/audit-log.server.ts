import { type Kysely, type RawBuilder, sql } from 'kysely'
import { AUDIT_LOG_ACTIONS, isFileAccess } from '~/lib/audit-log'
import type {
  AuditLogAction,
  AuditLogEntry,
  AuditLogFilters,
  AuditLogType,
} from '~/lib/audit-log'
import { auditEventDetail } from '~/lib/audit-event-detail'
import { timezoneDayUtcRange } from '~/lib/timezone-boundary.server'
import { shareableTitleSql, workspaceFilesNamedSql } from '~/modules/access'
import { env } from 'cloudflare:workers'
import type { DB } from '~/types/db'
import { workspaceAccessLog } from './access-log-name.server'
import { type FileAccessPage, fileAccessReader } from './access-log-search'

const AUDIT_ROW_SQL = sql<boolean>`(subject_type IS NOT NULL OR type IN ('artifact_created', 'version_published', 'visibility_changed'))`
const AUDIT_FILE_SQL = sql<string>`coalesce(shareable_id, subject_id)`
const IS_FILE_SQL = sql<boolean>`(shareable_id IS NOT NULL OR subject_type = 'shareable')`
const TARGET_NAME_NOW_SQL = sql<string>`CASE
  WHEN log.shareable_id IS NOT NULL OR log.subject_type = 'shareable'
    THEN ${shareableTitleSql(sql`coalesce(log.shareable_id, log.subject_id)`)}
  WHEN log.subject_type = 'user' THEN subject.name
  WHEN log.subject_type = 'project'
    THEN (SELECT name FROM artifact_containers WHERE id = log.subject_id)
  WHEN log.subject_type = 'workspace'
    THEN (SELECT name FROM workspaces WHERE id = log.subject_id)
END`

const FILE_LINK = /\/a\/([A-Za-z0-9_-]+)/u

type AuditLogRow = {
  id: string
  type: AuditLogType
  created_at: string
  payload: string | null
  via: DB['activities']['via']
  actor_user_id: string | null
  actor_email: string | null
  actor_name: string | null
  actor_kind: 'human' | 'bot' | null
  client_name: string | null
  target_id: string | null
  target_kind: string
  subject_name: string | null
  subject_email: string | null
}

export type AuditLogQuery = {
  workspaceId: string
  filters: AuditLogFilters
  timeZone: string
}

function auditTypes(action: AuditLogAction | ''): readonly AuditLogType[] {
  return action === ''
    ? Object.values(AUDIT_LOG_ACTIONS)
        .flat()
        .filter((type) => type !== 'audit_log.view')
    : AUDIT_LOG_ACTIONS[action]
}

type FileFilter = { ids: string[]; name: string }

async function findFiles(
  db: Kysely<DB>,
  workspaceId: string,
  file: string,
): Promise<FileFilter | null> {
  if (!file) return null
  const linkedId = FILE_LINK.exec(file)?.[1]
  if (linkedId) return { ids: [linkedId], name: '' }
  const { rows } = await sql<{ id: string }>`
    SELECT ${file} AS id
    UNION ${workspaceFilesNamedSql(workspaceId, file)}
    UNION SELECT ${AUDIT_FILE_SQL} FROM activities INDEXED BY activities_log_file
      WHERE workspace_id = ${workspaceId} AND ${AUDIT_ROW_SQL}
        AND instr(lower(subject_name), lower(${file})) > 0
  `.execute(db)
  return { ids: rows.map(({ id }) => id), name: file }
}

async function findPersonId(
  db: Kysely<DB>,
  email: string,
): Promise<string | null> {
  if (!email) return null
  const user = await db
    .selectFrom('users')
    .select('id')
    .where('email', '=', email)
    .executeTakeFirst()
  return user?.id ?? null
}

type Search = {
  query: AuditLogQuery
  personId: string | null
  files: FileFilter | null
  from: string | null
  until: string | null
}

async function loadChanges(
  db: Kysely<DB>,
  { query, personId, files, from, until }: Search,
  { before, limit }: FileAccessPage,
): Promise<AuditLogRow[]> {
  const { person, action } = query.filters
  const types = auditTypes(action).filter((type) => !isFileAccess(type))
  if (types.length === 0) return []
  const where = [
    sql`workspace_id = ${query.workspaceId}`,
    AUDIT_ROW_SQL,
    sql`type IN (${sql.join(types.map((type) => sql.lit(type)))})`,
  ]
  if (from) where.push(sql`created_at >= ${from}`)
  if (until) where.push(sql`created_at < ${until}`)
  if (before)
    where.push(sql`(created_at, id) < (${before.createdAt}, ${before.id})`)
  if (files) where.push(sql`${AUDIT_FILE_SQL} = file_id`, IS_FILE_SQL)
  const order = sql`ORDER BY created_at DESC, id DESC LIMIT ${limit}`
  const fileIds = sql`(SELECT value AS file_id FROM json_each(${JSON.stringify(files?.ids ?? [])})) CROSS JOIN activities INDEXED BY activities_log_file`
  const newest = (
    table: RawBuilder<unknown>,
    ...extra: RawBuilder<unknown>[]
  ) =>
    sql`SELECT activities.* FROM ${files ? fileIds : table} WHERE ${sql.join([...where, ...extra], sql` AND `)} ${order}`
  const by = (value: RawBuilder<unknown>) =>
    newest(
      sql`activities INDEXED BY activities_log_actor`,
      sql`coalesce(actor_email, actor_user_id) = ${value}`,
    )
  const about = (value: RawBuilder<unknown>) =>
    newest(
      sql`activities INDEXED BY activities_log_subject`,
      sql`coalesce(subject_email, subject_id) = ${value}`,
    )
  const byOrAbout = (key: string) =>
    sql`SELECT * FROM (${by(sql`${key}`)}) UNION SELECT * FROM (${about(sql`${key}`)})`
  const matching = !person
    ? newest(sql`activities`)
    : personId
      ? sql`${byOrAbout(person)} UNION ${byOrAbout(personId)} ${order}`
      : sql`${byOrAbout(person)} ${order}`
  const { rows } = await sql<AuditLogRow>`
    SELECT
      log.id, log.type, log.created_at, log.payload, log.via,
      log.actor_user_id,
      coalesce(log.actor_email, users.email) AS actor_email,
      coalesce(log.actor_name, users.name) AS actor_name,
      users.kind AS actor_kind, oauthClient.name AS client_name,
      coalesce(log.shareable_id, log.subject_id) AS target_id,
      coalesce(log.subject_type, 'shareable') AS target_kind,
      coalesce(log.subject_name, ${TARGET_NAME_NOW_SQL}) AS subject_name,
      coalesce(log.subject_email, subject.email) AS subject_email
    FROM (${matching}) AS log
    LEFT JOIN users ON users.id = log.actor_user_id
    LEFT JOIN users AS subject
      ON log.subject_type = 'user' AND subject.id = log.subject_id
    LEFT JOIN oauthClient
      ON log.client_type = 'oauth_client' AND oauthClient.clientId = log.client_id
  `.execute(db)
  return rows
}

type ReadRows = (page: FileAccessPage) => Promise<AuditLogRow[]>

function openAccesses({ query, files, from, until }: Search): ReadRows {
  const types = auditTypes(query.filters.action).filter(isFileAccess)
  if (types.length === 0) return () => Promise.resolve([])
  const read = fileAccessReader(
    workspaceAccessLog(query.workspaceId),
    env.BUCKET,
    {
      from: from ? Date.parse(from) : null,
      until: until ? Date.parse(until) : null,
      person: query.filters.person,
      file: files,
      type: types.length === 1 ? types[0]! : null,
    },
  )
  return async (page) =>
    (await read(page)).map((row) => ({
      ...row,
      target_kind: 'shareable',
      payload: null,
      subject_email: null,
    }))
}

const newestFirst = (a: AuditLogRow, b: AuditLogRow) =>
  Number(a.created_at < b.created_at) - Number(a.created_at > b.created_at) ||
  Number(a.id < b.id) - Number(a.id > b.id)

type ReadAuditLog = (page: {
  before: string | null
  limit: number
}) => Promise<{ entries: AuditLogEntry[]; before: string | null }>

export async function openAuditLog(
  db: Kysely<DB>,
  query: AuditLogQuery,
): Promise<ReadAuditLog> {
  const { filters, timeZone, workspaceId } = query
  const [files, personId] = await Promise.all([
    findFiles(db, workspaceId, filters.file),
    findPersonId(db, filters.person),
  ])
  const search: Search = {
    query,
    files,
    personId,
    from: filters.from && timezoneDayUtcRange(filters.from, timeZone).start,
    until: filters.to && timezoneDayUtcRange(filters.to, timeZone).end,
  }
  const readAccesses = openAccesses(search)
  return async ({ before, limit }) => {
    const [createdAt, id] = before?.split('~') ?? []
    const page: FileAccessPage = {
      before:
        id && !Number.isNaN(Date.parse(createdAt ?? ''))
          ? { createdAt: createdAt!, id }
          : null,
      limit,
    }
    const found = await Promise.all([
      loadChanges(db, search, page),
      readAccesses(page),
    ])
    const rows = found.flat().sort(newestFirst).slice(0, limit)
    const last = rows.length === limit ? rows.at(-1) : undefined
    return {
      entries: rows.map(toEntry),
      before: last ? `${last.created_at}~${last.id}` : null,
    }
  }
}

function toEntry(row: AuditLogRow): AuditLogEntry {
  return {
    id: row.id,
    action: row.type,
    createdAt: row.created_at,
    via: row.via,
    clientName: row.client_name,
    actorName: row.actor_name,
    actorEmail: row.actor_email,
    actorIsBot: row.actor_kind === 'bot' || row.via === 'bot',
    actor: null,
    subject:
      row.target_kind === 'user' && row.target_id && row.subject_email
        ? {
            id: row.target_id,
            email: row.subject_email,
            name: row.subject_name,
            image: null,
          }
        : null,
    targetKind: row.target_kind,
    targetId: row.target_id,
    targetName: row.subject_name,
    detail: {
      ...auditEventDetail({
        type: row.type,
        subjectId: row.target_id,
        payload: row.payload,
      }),
      targetEmail: row.subject_email,
    },
  }
}

export async function listAuditLogPeople(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<string[]> {
  const members = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select('users.email')
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('users.kind', '=', 'human')
    .orderBy('users.email')
    .execute()
  return members.map(({ email }) => email)
}
