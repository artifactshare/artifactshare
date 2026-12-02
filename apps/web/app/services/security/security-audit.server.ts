import type { Compilable, Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import type { RouterContextProvider } from 'react-router'
import { nowIso } from '~/lib/datetime'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { ctxContext, getCliAuthority, userContext } from '~/middleware/context'
import type { DB } from '~/types/db'

export type SecurityAuditAction = 'artifact.publish' | 'artifact.update'

export type BotReadAuditAction =
  | 'artifact.read'
  | 'artifact.list'
  | 'artifact.search'
  | 'comment.post'

export type BotReadAuditSubject = {
  type: 'shareable' | 'project' | 'workspace'
  id: string
}

export function recordBotRead(
  db: Kysely<DB>,
  context: Readonly<RouterContextProvider>,
  action: BotReadAuditAction,
  subject: BotReadAuditSubject,
): void {
  const user = context.get(userContext)
  if (user?.kind !== 'bot') return
  const authority = getCliAuthority(context)
  const failed = (error: unknown) =>
    logErrorDiagnostic('bot_read_audit_failed', error, { action })
  try {
    const write = db
      .insertInto('security_audit_records')
      .values({
        id: nanoid(),
        workspace_id: user.workspaceId,
        actor_type: 'bot',
        actor_id: user.id,
        client_type: 'cli_family',
        client_id:
          authority !== null && 'familyId' in authority
            ? authority.familyId
            : null,
        subject_type: subject.type,
        subject_id: subject.id,
        action,
        created_at: nowIso(),
      })
      .execute()
      .catch(failed)
    context.get(ctxContext).waitUntil(write)
  } catch (error) {
    failed(error)
  }
}

export function securityAuditInsertQuery(
  db: Kysely<DB>,
  input: {
    workspaceId: string
    actorId: string
    clientId: string | null
    development: boolean
    subjectId: string
    action: SecurityAuditAction
    createdAt: string
  },
): Compilable<unknown> {
  return db.insertInto('security_audit_records').values({
    id: nanoid(),
    workspace_id: input.workspaceId,
    actor_type: 'user',
    actor_id: input.actorId,
    client_type: input.development ? 'development' : 'oauth_client',
    client_id: input.clientId,
    subject_type: 'shareable',
    subject_id: input.subjectId,
    action: input.action,
    created_at: input.createdAt,
  })
}

const SECURITY_AUDIT_RETENTION_DAYS = 400
export const SECURITY_AUDIT_CLEANUP_BATCH_SIZE = 1000

export async function cleanupExpiredSecurityAuditRecords(
  db: Kysely<DB>,
  now: Date,
): Promise<number> {
  const cutoff = new Date(
    now.getTime() - SECURITY_AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString()
  const result = await db
    .deleteFrom('security_audit_records')
    .where(
      'id',
      'in',
      db
        .selectFrom('security_audit_records')
        .select('id')
        .where('created_at', '<=', cutoff)
        .orderBy('created_at')
        .orderBy('id')
        .limit(SECURITY_AUDIT_CLEANUP_BATCH_SIZE),
    )
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}

export async function cleanupExpiredDeceptionSignals(
  db: Kysely<DB>,
  now: Date,
): Promise<number> {
  const cutoff = new Date(
    now.getTime() - SECURITY_AUDIT_RETENTION_DAYS * 86400000,
  ).toISOString()
  const result = await db
    .deleteFrom('security_deception_signals')
    .where(
      'id',
      'in',
      db
        .selectFrom('security_deception_signals')
        .select('id')
        .where('first_detected_at', '<=', cutoff)
        .orderBy('first_detected_at')
        .orderBy('id')
        .limit(SECURITY_AUDIT_CLEANUP_BATCH_SIZE),
    )
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}
