import type { Kysely } from 'kysely'
import { nowIso } from '~/lib/datetime'
import type { DB } from '~/types/db'

type AccessRequestNotificationChannel = 'email' | 'slack'
export type AccessRequestNotificationOutcome = 'succeeded' | 'failed'
type AccessRequestNotificationPurpose = 'request' | 'resolution'

interface AccessRequestNotificationTarget {
  requestId: string
  channel: AccessRequestNotificationChannel
  endpointKey: string
  recipientUserId: string
  recipientEmail: string
  purpose?: AccessRequestNotificationPurpose
}

interface AccessRequestCreatedSnapshot {
  access_request_id: string
  artifact_id: string
  artifact_title: string
  project_id: string | null
  project_name: string | null
  requester_id: string
  requester_name: string | null
  requester_email: string
  handler_id: string
  handler_name: string | null
  handler_email: string
  actor_id: string
  actor_name: string | null
  actor_email: string
}

interface NotificationReservation {
  eventId: string
  workspaceId: string
  snapshot: AccessRequestCreatedSnapshot
}

export async function deliverAuditedAccessRequestNotification(
  db: Kysely<DB>,
  input: AccessRequestNotificationTarget,
  deliver: () => Promise<void>,
): Promise<AccessRequestNotificationOutcome | 'not-attempted'> {
  const reservation = await reserveNotificationAttempt(db, input)
  if (!reservation) return 'not-attempted'

  let outcome: AccessRequestNotificationOutcome = 'succeeded'
  try {
    await deliver()
  } catch {
    outcome = 'failed'
  }
  await persistNotificationOutcome(db, reservation, input, outcome)
  return outcome
}

async function reserveNotificationAttempt(
  db: Kysely<DB>,
  input: AccessRequestNotificationTarget,
): Promise<NotificationReservation | null> {
  try {
    const eventId = await notificationEventId(input)
    const resolution = (input.purpose ?? 'request') === 'resolution'
    const source = await db
      .selectFrom('activities')
      .select(['workspace_id', 'payload'])
      .where(
        'id',
        '=',
        resolution
          ? decisionEventId(input.requestId)
          : createdEventId(input.requestId),
      )
      .where(
        'type',
        'in',
        resolution
          ? (['access_request.approved', 'access_request.rejected'] as const)
          : (['access_request.created'] as const),
      )
      .executeTakeFirst()
    if (!source?.payload) {
      logReservationFailure(input)
      return null
    }

    const snapshot = parseCreatedSnapshot(source.payload, input.requestId)
    if (!snapshot) {
      logReservationFailure(input)
      return null
    }
    const reserved = await db
      .insertInto('access_request_notification_attempts')
      .values({ id: eventId, created_at: nowIso() })
      .onConflict((oc) => oc.column('id').doNothing())
      .returning('id')
      .executeTakeFirst()
    return reserved
      ? { eventId, workspaceId: source.workspace_id, snapshot }
      : null
  } catch {
    logReservationFailure(input)
    return null
  }
}

function logReservationFailure(input: {
  requestId: string
  channel: AccessRequestNotificationChannel
}): void {
  console.error(
    JSON.stringify({
      event: 'access_request_notification_audit_reservation_failed',
      requestId: input.requestId,
      channel: input.channel,
    }),
  )
}

async function persistNotificationOutcome(
  db: Kysely<DB>,
  reservation: NotificationReservation,
  input: AccessRequestNotificationTarget,
  outcome: AccessRequestNotificationOutcome,
): Promise<void> {
  const payload = JSON.stringify({
    ...reservation.snapshot,
    recipient_id: input.recipientUserId,
    recipient_email: input.recipientEmail,
    notification_channel: input.channel,
    notification_purpose: input.purpose ?? 'request',
    delivery_outcome: outcome,
  })
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await db
        .insertInto('activities')
        .values({
          id: reservation.eventId,
          workspace_id: reservation.workspaceId,
          actor_user_id: null,
          via: 'system',
          type: `access_request.${input.channel}.${outcome}`,
          subject_type: 'access_request',
          subject_id: input.requestId,
          payload,
          created_at: nowIso(),
        })
        .onConflict((oc) => oc.column('id').doNothing())
        .execute()
      return
    } catch {}
  }
  console.error(
    JSON.stringify({
      event: 'access_request_notification_audit_outcome_failed',
      requestId: input.requestId,
      channel: input.channel,
      outcome,
    }),
  )
}

function parseCreatedSnapshot(
  payload: string,
  requestId: string,
): AccessRequestCreatedSnapshot | null {
  try {
    const value = JSON.parse(payload) as Partial<AccessRequestCreatedSnapshot>
    if (
      value.access_request_id !== requestId ||
      typeof value.artifact_id !== 'string' ||
      typeof value.artifact_title !== 'string' ||
      typeof value.requester_id !== 'string' ||
      typeof value.requester_email !== 'string' ||
      typeof value.handler_id !== 'string' ||
      typeof value.handler_email !== 'string' ||
      typeof value.actor_id !== 'string' ||
      typeof value.actor_email !== 'string'
    ) {
      return null
    }
    return value as AccessRequestCreatedSnapshot
  } catch {
    return null
  }
}

function createdEventId(requestId: string): string {
  return `access-request-created:${requestId}`
}

function decisionEventId(requestId: string): string {
  return `access-request-decision:${requestId}`
}

async function notificationEventId(
  input: AccessRequestNotificationTarget,
): Promise<string> {
  const purpose = input.purpose ?? 'request'
  const identity =
    purpose === 'request'
      ? `${input.requestId}\u0000${input.channel}\u0000${input.endpointKey}`
      : `${input.requestId}\u0000${purpose}\u0000${input.channel}\u0000${input.endpointKey}`
  const bytes = new TextEncoder().encode(identity)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  return `access-request-notification:${hex}`
}
