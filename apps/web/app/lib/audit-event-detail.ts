import type { AuditEventEntry } from './team-management'

function parsePayload(payload: string | null): Record<string, unknown> | null {
  if (!payload) return null
  try {
    return JSON.parse(payload) as Record<string, unknown>
  } catch {
    return null
  }
}

function textValues(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null) return null
  return Object.fromEntries(
    Object.entries(value).filter(([, text]) => typeof text === 'string'),
  )
}

export function auditEventDetail({
  type,
  subjectId,
  payload,
}: {
  type: string
  subjectId: string | null
  payload: string | null
}): AuditEventEntry['detail'] {
  const raw = parsePayload(payload)
  const stringValue = (key: string) =>
    typeof raw?.[key] === 'string' ? raw[key] : null
  return {
    name: stringValue('name'),
    email: stringValue('email'),
    from: stringValue('from') ?? stringValue('before_link_expires_at'),
    fromName: stringValue('from_name'),
    to: stringValue('to') ?? stringValue('after_link_expires_at'),
    fromRole: stringValue('from_role'),
    toRole: stringValue('to_role'),
    recipientEmail: stringValue('recipient_email'),
    artifactCount:
      typeof raw?.artifact_count === 'number' ? raw.artifact_count : null,
    accessRequestId: stringValue('access_request_id'),
    artifactId:
      type === 'artifact.publisher_adopted'
        ? subjectId
        : stringValue('artifact_id'),
    publisherClientId: stringValue('publisher_client_id'),
    publisherClientName: stringValue('publisher_client_name'),
    previousPublisherClientName: stringValue('previous_publisher_client_name'),
    previousPublisherClientId: stringValue('previous_publisher_client_id'),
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
    actorEmail: stringValue('actor_email'),
    notificationChannel: stringValue('notification_channel'),
    deliveryOutcome: stringValue('delivery_outcome'),
    resolutionScope: stringValue('resolution_scope'),
    decisionStatus: stringValue('decision_status'),
    stopReason: type === 'bot.stop' ? stringValue('reason') : null,
    skillVersion: typeof raw?.number === 'number' ? raw.number : null,
    skillSource: stringValue('source'),
    defaultLevel: stringValue('level'),
    keptPrevious:
      typeof raw?.kept_previous === 'boolean' ? raw.kept_previous : null,
    restoredFrom:
      typeof raw?.restored_from === 'number' ? raw.restored_from : null,
    copiedFromName: stringValue('copied_from_name'),
    fromProjectName: stringValue('from_project_name'),
    toProjectName: stringValue('to_project_name'),
    reason: stringValue('reason'),
    method: stringValue('method'),
    filters: textValues(raw?.filters),
  }
}
