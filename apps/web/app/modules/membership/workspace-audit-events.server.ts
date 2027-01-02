import type { Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { AUDIT_ACTIVITY_TYPES } from '~/lib/activity-kinds'
import {
  type AuditEventsPageResult,
  AUDIT_EVENTS_PAGE_SIZE,
} from '~/lib/team-management'

export async function loadAuditEventsPage(
  db: Kysely<DB>,
  workspaceId: string,
  requestedPage: number,
): Promise<AuditEventsPageResult> {
  const base = db
    .selectFrom('activities')
    .leftJoin('users as actor', 'actor.id', 'activities.actor_user_id')
    .leftJoin('users as subject', (join) =>
      join
        .onRef('subject.id', '=', 'activities.subject_id')
        .on('activities.subject_type', '=', 'user'),
    )
    .where('activities.workspace_id', '=', workspaceId)
    .where('activities.subject_type', 'is not', null)
    .where('activities.type', 'in', AUDIT_ACTIVITY_TYPES)
  const totalRow = await base
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .executeTakeFirstOrThrow()
  const total = Number(totalRow.count)
  if (total === 0) return { events: [], total: 0, page: 1 }
  const pageCount = Math.max(1, Math.ceil(total / AUDIT_EVENTS_PAGE_SIZE))
  const page = Math.min(
    Number.isFinite(requestedPage) && requestedPage >= 1 ? requestedPage : 1,
    pageCount,
  )
  const rows = await base
    .select([
      'activities.id',
      'activities.type',
      'activities.payload',
      'activities.subject_id as audit_subject_id',
      'activities.created_at',
      'actor.id as actor_id',
      'actor.email as actor_email',
      'actor.name as actor_name',
      'actor.image as actor_image',
      'actor.kind as actor_kind',
      'subject.id as subject_id',
      'subject.email as subject_email',
      'subject.name as subject_name',
      'subject.image as subject_image',
      'subject.kind as subject_kind',
    ])
    .orderBy('activities.created_at', 'desc')
    .orderBy('activities.id', 'desc')
    .limit(AUDIT_EVENTS_PAGE_SIZE)
    .offset((page - 1) * AUDIT_EVENTS_PAGE_SIZE)
    .execute()
  return {
    total,
    page,
    events: rows.map((row) => {
      const raw = row.payload
        ? (() => {
            try {
              return JSON.parse(row.payload) as Record<string, unknown>
            } catch {
              return null
            }
          })()
        : null
      const stringValue = (key: string) =>
        typeof raw?.[key] === 'string' ? (raw[key] as string) : null
      const count =
        typeof raw?.artifact_count === 'number' ? raw.artifact_count : null
      const accessRequestActorAction = [
        'access_request.created',
        'access_request.approved',
        'access_request.rejected',
      ].includes(row.type)
      const snapshotActorEmail = stringValue('actor_email')
      const snapshotActor =
        accessRequestActorAction && snapshotActorEmail
          ? {
              id: stringValue('actor_id') ?? `audit-actor:${row.id}`,
              email: snapshotActorEmail,
              name: stringValue('actor_name'),
              image: null,
              kind: 'human' as const,
            }
          : null
      return {
        id: row.id,
        action: row.type,
        createdAt: row.created_at,
        actor:
          snapshotActor ??
          (row.actor_id
            ? {
                id: row.actor_id,
                email: row.actor_email!,
                name: row.actor_name,
                image: row.actor_image,
                kind: row.actor_kind ?? undefined,
              }
            : null),
        subject: row.subject_id
          ? {
              id: row.subject_id,
              email: row.subject_email!,
              name: row.subject_name,
              image: row.subject_image,
              kind: row.subject_kind ?? undefined,
            }
          : null,
        detail: {
          name: stringValue('name'),
          email: stringValue('email'),
          from: stringValue('from'),
          fromName: stringValue('from_name'),
          to: stringValue('to'),
          fromRole: stringValue('from_role'),
          toRole: stringValue('to_role'),
          recipientEmail: stringValue('recipient_email'),
          artifactCount: count,
          accessRequestId: stringValue('access_request_id'),
          artifactId:
            row.type === 'artifact.publisher_adopted'
              ? row.audit_subject_id
              : stringValue('artifact_id'),
          publisherClientId: stringValue('publisher_client_id'),
          publisherClientName: stringValue('publisher_client_name'),
          previousPublisherClientName: stringValue(
            'previous_publisher_client_name',
          ),
          previousPublisherClientId: stringValue(
            'previous_publisher_client_id',
          ),
          artifactTitle: stringValue('artifact_title'),
          projectId: stringValue('project_id'),
          projectName: stringValue('project_name'),
          requesterId: stringValue('requester_id'),
          requesterName: stringValue('requester_name'),
          requesterEmail: stringValue('requester_email'),
          handlerId: stringValue('handler_id'),
          handlerName: stringValue('handler_name'),
          handlerEmail: stringValue('handler_email'),
          actorId: stringValue('actor_id'),
          actorName: stringValue('actor_name'),
          actorEmail: snapshotActorEmail,
          notificationChannel: stringValue('notification_channel'),
          deliveryOutcome: stringValue('delivery_outcome'),
          resolutionScope: stringValue('resolution_scope'),
          decisionStatus: stringValue('decision_status'),
          stopReason: row.type === 'bot.stop' ? stringValue('reason') : null,
          skillVersion: typeof raw?.number === 'number' ? raw.number : null,
          skillSource: stringValue('source'),
          defaultLevel: stringValue('level'),
          keptPrevious:
            typeof raw?.kept_previous === 'boolean' ? raw.kept_previous : null,
          restoredFrom:
            typeof raw?.restored_from === 'number' ? raw.restored_from : null,
          copiedFromName: stringValue('copied_from_name'),
        },
      }
    }),
  }
}
