import { waitUntil } from 'cloudflare:workers'
import { type Kysely, sql } from 'kysely'
import { nanoid } from 'nanoid'
import { type AuditSource, currentAuditSource } from '~/lib/audit-source.server'
import type { AuditLogFilters, FileAccessType } from '~/lib/audit-log'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { isFlagOn } from '~/lib/feature-flags.server'
import { shareableNamed } from '~/modules/access'
import { createDb } from '~/services/db.server'
import type { DB } from '~/types/db'
import { onAccessLog } from './access-log-name.server'

const SAME_SEARCH_WINDOW_MS = 60_000

export function auditLogEnabled(workspaceId: string): Promise<boolean> {
  return isFlagOn('business-audit-log', { workspaceId })
}

export function recordFileAccess(
  type: FileAccessType,
  shareableId: string,
): void {
  const source = currentAuditSource()
  if (!source) {
    console.error('audit_source_missing', { type })
    return
  }
  waitUntil(storeFileAccess(createDb(), source, type, shareableId, Date.now()))
}

async function storeFileAccess(
  db: Kysely<DB>,
  { actorUserId, via, client }: AuditSource,
  type: FileAccessType,
  shareableId: string,
  at: number,
): Promise<void> {
  try {
    const file = await shareableNamed(db, shareableId)
    if (!file || !(await auditLogEnabled(file.workspaceId))) return
    const [actor, app] = await Promise.all([
      actorUserId === null
        ? null
        : db
            .selectFrom('users')
            .select(['id', 'email', 'name', 'kind'])
            .where('id', '=', actorUserId)
            .executeTakeFirst(),
      client?.type === 'oauth_client' && client.id
        ? db
            .selectFrom('oauthClient')
            .select('name')
            .where('clientId', '=', client.id)
            .executeTakeFirst()
        : null,
    ])
    await onAccessLog(file.workspaceId, (log) =>
      log.record(file.workspaceId, {
        type,
        at,
        file: { id: shareableId, name: file.name },
        actor: actor ?? null,
        via,
        clientName: app?.name ?? null,
      }),
    )
  } catch (error) {
    logErrorDiagnostic('audit_file_access_failed', error, { type })
  }
}

export async function recordAuditLogRead(
  db: Kysely<DB>,
  type: 'audit_log.view' | 'audit_log.export',
  input: { workspaceId: string; userId: string; filters: AuditLogFilters },
): Promise<void> {
  const { workspaceId, userId } = input
  const used = Object.entries(input.filters).filter(([, value]) => value !== '')
  const payload = used.length
    ? JSON.stringify({ filters: Object.fromEntries(used) })
    : null
  const at = Date.now()
  await onAccessLog(workspaceId, (log) => log.watch(workspaceId))
  await sql`
    INSERT INTO activities (
      id, workspace_id, type, actor_user_id, via, subject_type, subject_id,
      payload, created_at
    )
    SELECT ${nanoid()}, ${workspaceId}, ${type}, ${userId}, 'web', 'workspace',
      ${workspaceId}, ${payload}, ${new Date(at).toISOString()}
    WHERE ${type === 'audit_log.export' ? 1 : 0} OR NOT EXISTS (
      SELECT 1 FROM activities
      WHERE workspace_id = ${workspaceId}
        AND actor_user_id = ${userId}
        AND type = ${type}
        AND created_at > ${new Date(at - SAME_SEARCH_WINDOW_MS).toISOString()}
        AND payload IS ${payload}
    )
  `.execute(db)
}

type SignInAuditEvent = {
  kind: 'sign_in' | 'sign_in_failed' | 'sign_out'
  userId: string
  method: string | null
  reason: string | null
  at: string
}

export async function recordSignInAudit(
  db: Kysely<DB>,
  event: SignInAuditEvent,
): Promise<void> {
  const identityProven = event.kind !== 'sign_in_failed'
  try {
    const user = await db
      .selectFrom('users')
      .select(['workspace_id', 'email', 'name'])
      .where('id', '=', event.userId)
      .executeTakeFirst()
    if (!user || !(await auditLogEnabled(user.workspace_id))) return
    const workspaceId = user.workspace_id
    await onAccessLog(workspaceId, (log) => log.watch(workspaceId))
    await db
      .insertInto('activities')
      .values({
        id: nanoid(),
        workspace_id: user.workspace_id,
        type: `auth.${event.kind}`,
        actor_user_id: identityProven ? event.userId : null,
        actor_email: identityProven ? user.email : null,
        actor_name: identityProven ? user.name : null,
        via: 'web',
        subject_type: 'user',
        subject_id: event.userId,
        subject_name: user.name,
        subject_email: user.email,
        payload: sql`json_patch('{}', json_object('method', ${event.method}, 'reason', ${event.reason}))`,
        created_at: event.at,
      })
      .execute()
  } catch (error) {
    logErrorDiagnostic('audit_sign_in_failed', error, { kind: event.kind })
  }
}
