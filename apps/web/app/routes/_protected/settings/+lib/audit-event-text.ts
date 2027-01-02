import { MESSAGES, type TKey } from '~/i18n/messages'
import type { SkillPublishSource } from '~/services/skill/skill-manifest.server'
import { isVisibility, type ProjectBaseVisibility } from '~/lib/shareable-types'
import { type AuditEventEntry, displayName } from '~/lib/team-management'
import {
  projectScopeLabelKey,
  shortVisibilityLabelKey,
} from '~/lib/visibility-labels'

export function auditActionText(
  action: string,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string {
  return keyText('team.activity.action', action, t)
}

export function auditSubjectText(
  event: AuditEventEntry,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string {
  const d = event.detail
  const user = event.subject ? displayName(event.subject) : null
  switch (event.action) {
    case 'member.remove':
    case 'member.restore':
      return [d.name, d.email].filter(Boolean).join(' · ')
    case 'admin.grant':
    case 'admin.revoke':
      return [
        user,
        d.fromRole && d.toRole
          ? `${roleText(d.fromRole, t)} → ${roleText(d.toRole, t)}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'cli.refresh_credential.issue':
    case 'cli.refresh_credential.revoke':
    case 'cli.refresh_credential.rotate':
    case 'cli.refresh_credential.use_legacy':
      return user ?? t('team.tokens.cli.session')
    case 'owner.transfer':
      return user ?? ''
    case 'assets.transfer':
      return [
        user,
        d.recipientEmail,
        d.artifactCount == null
          ? null
          : t('team.activity.artifactCount', { count: d.artifactCount }),
      ]
        .filter(Boolean)
        .join(' · ')
    case 'plan.change':
      return [d.from, d.to]
        .filter((plan): plan is string => Boolean(plan))
        .map((plan) => planText(plan, t))
        .join(' → ')
    case 'artifact.publisher_adopted':
      return `${d.artifactTitle ?? d.artifactId ?? '—'} · ${d.previousPublisherClientName ?? d.previousPublisherClientId ?? '—'} → ${d.publisherClientName ?? d.publisherClientId ?? '—'}`
    case 'artifact.delete':
      return d.name ?? ''
    case 'bot.destinations.update':
      return user ?? d.name ?? ''
    case 'bot.owner.transfer':
      return [d.name ?? user, d.recipientEmail].filter(Boolean).join(' \u00b7 ')
    case 'bot.project.remove':
      return [d.name ?? user, d.projectName].filter(Boolean).join(' \u00b7 ')
    case 'bot.stop':
      return [
        d.name ?? user,
        d.stopReason === 'unused'
          ? t('team.activity.botStop.unused')
          : d.stopReason === 'destinations-archived'
            ? t('team.activity.botStop.destinationsArchived')
            : d.stopReason === 'owner-left'
              ? t('team.activity.botStop.ownerLeft')
              : null,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'bot.create':
    case 'bot.credential.reissue':
      return d.name ?? user ?? ''
    case 'access_request.created':
      return accessRequestDetails(event, t, [
        requesterText(event),
        d.handlerEmail
          ? t('team.activity.accessRequest.handler', {
              email: d.handlerEmail,
            })
          : null,
      ])
    case 'access_request.email.succeeded':
    case 'access_request.email.failed':
    case 'access_request.slack.succeeded':
    case 'access_request.slack.failed':
      return accessRequestDetails(event, t, [d.recipientEmail])
    case 'access_request.approved':
      return accessRequestDetails(event, t, [
        requesterText(event),
        d.resolutionScope
          ? t(
              d.resolutionScope === 'project'
                ? 'team.activity.accessRequest.scope.project'
                : 'team.activity.accessRequest.scope.artifact',
            )
          : null,
      ])
    case 'access_request.rejected':
      return accessRequestDetails(event, t, [requesterText(event)])
    case 'skill.version.publish':
      return [
        d.name,
        d.skillVersion == null
          ? null
          : t('team.activity.skill.version', { number: d.skillVersion }),
        d.skillSource && Object.hasOwn(SKILL_SOURCE_LABELS, d.skillSource)
          ? t(SKILL_SOURCE_LABELS[d.skillSource as SkillPublishSource], {
              number: d.restoredFrom ?? '?',
              from: d.copiedFromName ?? '?',
            })
          : d.skillSource,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'skill.default.set':
    case 'skill.default.clear':
      return [d.name, skillDefaultLevelText(event, t)]
        .filter(Boolean)
        .join(' · ')
    case 'skill.maintainer.add':
    case 'skill.maintainer.remove':
      return [d.name, user].filter(Boolean).join(' · ')
    case 'skill.owner.transfer':
      return [
        d.name,
        d.keptPrevious ? t('team.activity.skill.keptPrevious') : null,
        `${d.fromName ?? d.from ?? '—'} → ${user ?? d.to ?? '—'}`,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'skill.visibility.change':
      return [
        d.name,
        isVisibility(d.from) && isVisibility(d.to)
          ? `${t(shortVisibilityLabelKey(d.from))} → ${t(shortVisibilityLabelKey(d.to))}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'share.grant':
    case 'share.revoke':
    case 'project.member.add':
    case 'project.member.remove':
    case 'project.member.role_change':
      return [d.targetEmail, changeText(d.fromRole, d.toRole, t)]
        .filter(Boolean)
        .join(' · ')
    case 'member.add':
      return [d.targetEmail, d.toRole ? roleText(d.toRole, t) : null]
        .filter(Boolean)
        .join(' · ')
    case 'visibility_changed':
      return isVisibility(d.from) && isVisibility(d.to)
        ? `${t(shortVisibilityLabelKey(d.from))} → ${t(shortVisibilityLabelKey(d.to))}`
        : ''
    case 'project.audience.change':
      return [
        isProjectScope(d.from) && isProjectScope(d.to) && d.from !== d.to
          ? `${t(projectScopeLabelKey(d.from))} → ${t(projectScopeLabelKey(d.to))}`
          : null,
        d.fromRole !== d.toRole ? changeText(d.fromRole, d.toRole, t) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'link.expiry.change':
    case 'shareable.link.reopen':
      return `${expiryText(d.from, t)} → ${expiryText(d.to, t)}`
    case 'artifact.move':
      return `${d.fromProjectName ?? t('team.audit.personalPlace')} → ${d.toProjectName ?? t('team.audit.personalPlace')}`
    case 'auth.sign_in':
    case 'auth.sign_in_failed':
    case 'auth.sign_out':
      return [
        d.targetEmail,
        d.method
          ? (SIGN_IN_METHODS[d.method] ??
            keyText('team.audit.method', d.method, t))
          : null,
        d.reason ? keyText('team.audit.reason', d.reason, t) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'audit_log.view':
    case 'audit_log.export':
      return auditFiltersText(d.filters ?? {}, t)
    default:
      return ''
  }
}

export function auditFiltersText(
  filters: Record<string, string>,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string {
  return Object.entries(filters)
    .filter(([, value]) => value !== '')
    .map(([name, value]) =>
      t('team.audit.filterValue', {
        name: keyText('team.audit', name, t),
        value:
          name === 'action' ? keyText('team.audit.action', value, t) : value,
      }),
    )
    .join(' · ')
}

const SIGN_IN_METHODS: Record<string, string> = {
  google: 'Google',
  microsoft: 'Microsoft',
}

function keyText(
  prefix: string,
  value: string,
  t: (key: TKey) => string,
): string {
  const key = `${prefix}.${value}`
  return key in MESSAGES.en ? t(key as TKey) : value
}

function isProjectScope(value: unknown): value is ProjectBaseVisibility {
  return value === 'private' || value === 'workspace'
}

function changeText(
  from: string | null | undefined,
  to: string | null | undefined,
  t: (key: TKey) => string,
): string {
  return [from, to]
    .filter((role): role is string => Boolean(role))
    .map((role) => roleText(role, t))
    .join(' → ')
}

function expiryText(
  expiresAt: string | null | undefined,
  t: (key: TKey) => string,
): string {
  return expiresAt?.slice(0, 10) ?? t('team.audit.expiry.none')
}

const SKILL_SOURCE_LABELS: Record<SkillPublishSource, TKey> = {
  folder: 'team.activity.skill.source.folder',
  github: 'team.activity.skill.source.github',
  to: 'team.activity.skill.source.to',
  follow: 'team.activity.skill.source.follow',
  rollback: 'team.activity.skill.source.rollback',
  restore: 'team.activity.skill.source.restore',
  copy: 'team.activity.skill.source.copy',
}

function skillDefaultLevelText(
  event: AuditEventEntry,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string | null {
  const { defaultLevel, projectName } = event.detail
  if (defaultLevel === 'project')
    return projectName
      ? t('team.activity.skill.default.project', { project: projectName })
      : null
  if (defaultLevel === 'user') return t('team.activity.skill.default.user')
  if (defaultLevel === 'workspace')
    return t('team.activity.skill.default.workspace')
  return null
}

function accessRequestDetails(
  event: AuditEventEntry,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
  values: Array<string | null | undefined>,
): string {
  const d = event.detail
  const requestId = d.accessRequestId
    ? t('team.activity.accessRequest.id', {
        id: d.accessRequestId.slice(0, 8),
      })
    : null
  const project = d.projectName
    ? t('team.activity.accessRequest.project', { project: d.projectName })
    : null
  return [d.artifactTitle, project, ...values, requestId]
    .filter(Boolean)
    .join(' · ')
}

function requesterText(event: AuditEventEntry): string | null {
  const { requesterName, requesterEmail } = event.detail
  if (!requesterName) return requesterEmail ?? null
  return requesterEmail ? `${requesterName} (${requesterEmail})` : requesterName
}

function roleText(role: string, t: (key: TKey) => string): string {
  const labels: Record<string, string> = {
    owner: 'team.members.role.owner',
    admin: 'team.members.role.admin',
    member: 'team.members.role.member',
    viewer: 'projectShareDefaults.role.viewer',
    contributor: 'projectShareDefaults.role.contributor',
    manager: 'projectShareDefaults.role.manager',
  }
  return labels[role] ? t(labels[role] as TKey) : role
}

function planText(plan: string, t: (key: TKey) => string): string {
  const labels: Record<string, string> = {
    free: 'billing.plan.free',
    plus: 'billing.plan.plus',
    team: 'billing.plan.team',
  }
  return labels[plan] ? t(labels[plan] as TKey) : plan
}
