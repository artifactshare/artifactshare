import { waitUntil } from 'cloudflare:workers'
import { type Kysely, sql } from 'kysely'
import { nanoid } from 'nanoid'
import { type AuditSource, currentAuditSource } from '~/lib/audit-source.server'
import { nowIso } from '~/lib/datetime'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { isFlagOn } from '~/lib/feature-flags.server'
import { shareableWorkspaceId } from '~/modules/access'
import { createDb } from '~/services/db.server'
import type { DB } from '~/types/db'

const SAME_ACCESS_WINDOW_MS = 60_000

function auditLogEnabled(workspaceId: string): Promise<boolean> {
  return isFlagOn('business-audit-log', { workspaceId })
}

// invariant: a page that reloads its data, or a read split into parts, is one
// row; visitors without an account cannot be told apart, so each view is one
// (test: apps/web/app/services/audit/audit-recording.server.test.ts).
export function recordFileAccess(
  type: 'artifact.view' | 'artifact.download',
  shareableId: string,
): void {
  const source = currentAuditSource()
  if (!source) {
    console.error('audit_source_missing', { type })
    return
  }
  waitUntil(insertFileAccess(createDb(), source, type, shareableId, nowIso()))
}

async function insertFileAccess(
  db: Kysely<DB>,
  { actorUserId, via, client }: AuditSource,
  type: 'artifact.view' | 'artifact.download',
  shareableId: string,
  at: string,
): Promise<void> {
  try {
    const workspaceId = await shareableWorkspaceId(db, shareableId)
    if (!workspaceId || !(await auditLogEnabled(workspaceId))) return
    const windowStart = new Date(
      Date.parse(at) - SAME_ACCESS_WINDOW_MS,
    ).toISOString()
    const repeated = db
      .selectFrom('activities as recent')
      .select('recent.id')
      .where('recent.workspace_id', '=', workspaceId)
      .where('recent.subject_type', 'is not', null)
      .where('recent.subject_id', '=', shareableId)
      .where('recent.created_at', '>', windowStart)
      .where('recent.type', '=', type)
      .where('recent.actor_user_id', '=', actorUserId)
      .where('recent.via', '=', via)
    await sql`
      INSERT INTO activities (
        id, workspace_id, type, actor_user_id, via, client_type, client_id,
        subject_type, subject_id, created_at
      )
      SELECT
        ${nanoid()}, ${workspaceId}, ${type}, ${actorUserId}, ${via},
        ${client?.type ?? null}, ${client?.id ?? null},
        'shareable', ${shareableId}, ${at}
      WHERE NOT EXISTS ${repeated}
    `.execute(db)
  } catch (error) {
    logErrorDiagnostic('audit_file_access_failed', error, { type })
  }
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
