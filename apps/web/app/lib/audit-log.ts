import type { DB } from '~/types/db'
import type { AuditLogType as ChangeType } from './activity-kinds'
import type { AuditEventEntry } from './team-management'

export type FileAccessType = 'artifact.view' | 'artifact.download'

export type AuditLogType = ChangeType | FileAccessType

export const AUDIT_LOG_ACTIONS = {
  view: ['artifact.view'],
  download: ['artifact.download'],
  sharing: [
    'share.grant',
    'share.revoke',
    'visibility_changed',
    'link.expiry.change',
    'shareable.link.reopen',
    'shareable.link.resume',
    'shareable.link.suspend',
    'access_request.created',
    'access_request.approved',
    'access_request.rejected',
    'access_request.email.succeeded',
    'access_request.email.failed',
    'access_request.slack.succeeded',
    'access_request.slack.failed',
  ],
  files: [
    'artifact_created',
    'version_published',
    'artifact.move',
    'artifact.delete',
    'artifact.delete.personal',
    'artifact.publisher_adopted',
    'assets.transfer',
  ],
  projects: [
    'project.member.add',
    'project.member.remove',
    'project.member.role_change',
    'project.audience.change',
  ],
  members: [
    'member.add',
    'member.remove',
    'member.restore',
    'admin.grant',
    'admin.revoke',
    'owner.transfer',
    'plan.change',
    'workspace.external_access.change',
    'workspace.integration.apply',
  ],
  signIn: [
    'auth.sign_in',
    'auth.sign_in_failed',
    'auth.sign_out',
    'cli.refresh_credential.issue',
    'cli.refresh_credential.revoke',
    'cli.refresh_credential.rotate',
    'cli.refresh_credential.use_legacy',
  ],
  bots: [
    'bot.create',
    'bot.cancel',
    'bot.stop',
    'bot.credential.reissue',
    'bot.destinations.update',
    'bot.owner.transfer',
    'bot.project.remove',
  ],
  skills: [
    'skill.version.publish',
    'skill.visibility.change',
    'skill.default.set',
    'skill.default.clear',
    'skill.maintainer.add',
    'skill.maintainer.remove',
    'skill.owner.transfer',
  ],
  log: ['audit_log.view', 'audit_log.export'],
} as const satisfies Record<string, readonly AuditLogType[]>

export function isFileAccess(type: AuditLogType): type is FileAccessType {
  return type === 'artifact.view' || type === 'artifact.download'
}

export type AuditLogAction = keyof typeof AUDIT_LOG_ACTIONS

export type AuditLogFilters = {
  from: string
  to: string
  person: string
  file: string
  action: AuditLogAction | ''
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u

function dayParam(params: URLSearchParams, name: string): string {
  const value = params.get(name) ?? ''
  const isDay =
    DAY_PATTERN.test(value) &&
    new Date(`${value}T00:00:00Z`).toJSON()?.startsWith(value)
  return isDay ? value : ''
}

export function parseAuditLogFilters(params: URLSearchParams): AuditLogFilters {
  const action = params.get('action') ?? ''
  return {
    from: dayParam(params, 'from'),
    to: dayParam(params, 'to'),
    person: (params.get('person') ?? '').trim().toLowerCase(),
    file: (params.get('file') ?? '').trim(),
    action: Object.hasOwn(AUDIT_LOG_ACTIONS, action)
      ? (action as AuditLogAction)
      : '',
  }
}

export function auditLogSearch(
  filters: Partial<AuditLogFilters>,
  before?: string,
): string {
  const params = new URLSearchParams(
    Object.entries(filters).filter(([, value]) => value !== ''),
  )
  if (before) params.set('before', before)
  const search = params.toString()
  return search ? `?${search}` : ''
}

export type AuditLogEntry = AuditEventEntry & {
  action: AuditLogType
  via: DB['activities']['via']
  clientName: string | null
  actorName: string | null
  actorEmail: string | null
  actorIsBot: boolean
  targetKind: string
  targetId: string | null
  targetName: string | null
}

export type AuditLogPage = {
  filters: AuditLogFilters
  entries: AuditLogEntry[]
  before: string | null
  isFirstPage: boolean
  people: string[]
  timeZone: string
  origin: string
}
