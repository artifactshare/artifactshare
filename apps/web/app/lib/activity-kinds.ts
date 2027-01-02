import type { DB } from '~/types/db'

type ActivityType = DB['activities']['type']

type ActivityKind = {
  audit: 'every-workspace' | 'business-only' | null
  feed: boolean
  retentionDays: number | null
}

const AUDIT_ACCESS_RETENTION_DAYS = 400

const ACTIVITY_KINDS = {
  artifact_created: { audit: 'business-only', feed: true, retentionDays: null },
  version_published: {
    audit: 'business-only',
    feed: true,
    retentionDays: null,
  },
  comment_posted: { audit: null, feed: true, retentionDays: null },
  artifact_viewed: { audit: null, feed: true, retentionDays: 90 },
  visibility_changed: {
    audit: 'business-only',
    feed: false,
    retentionDays: null,
  },
  link_reported: { audit: null, feed: false, retentionDays: 90 },
  link_suspended: { audit: null, feed: false, retentionDays: null },
  link_resumed: { audit: null, feed: false, retentionDays: null },
  link_appealed: { audit: null, feed: false, retentionDays: 90 },
  'access_request.approved': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'access_request.created': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'access_request.email.failed': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'access_request.email.succeeded': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'access_request.rejected': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'access_request.slack.failed': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'access_request.slack.succeeded': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'admin.grant': { audit: 'every-workspace', feed: false, retentionDays: null },
  'admin.revoke': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'artifact.delete': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'artifact.publisher_adopted': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'assets.transfer': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'bot.cancel': { audit: 'every-workspace', feed: false, retentionDays: null },
  'bot.create': { audit: 'every-workspace', feed: false, retentionDays: null },
  'bot.credential.reissue': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'bot.destinations.update': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'bot.owner.transfer': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'bot.project.remove': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'bot.stop': { audit: 'every-workspace', feed: false, retentionDays: null },
  'cli.refresh_credential.issue': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'cli.refresh_credential.revoke': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'cli.refresh_credential.rotate': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'cli.refresh_credential.use_legacy': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'member.remove': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'member.restore': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'owner.transfer': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'plan.change': { audit: 'every-workspace', feed: false, retentionDays: null },
  'shareable.link.reopen': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'shareable.link.resume': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'shareable.link.suspend': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'skill.default.clear': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'skill.default.set': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'skill.maintainer.add': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'skill.maintainer.remove': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'skill.owner.transfer': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'skill.version.publish': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'skill.visibility.change': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'workspace.external_access.change': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'workspace.integration.apply': {
    audit: 'every-workspace',
    feed: false,
    retentionDays: null,
  },
  'artifact.list': { audit: null, feed: false, retentionDays: 400 },
  'artifact.publish': { audit: null, feed: false, retentionDays: 400 },
  'artifact.read': { audit: null, feed: false, retentionDays: 400 },
  'artifact.search': { audit: null, feed: false, retentionDays: 400 },
  'artifact.update': { audit: null, feed: false, retentionDays: 400 },
  'comment.post': { audit: null, feed: false, retentionDays: 400 },
  'artifact.delete.personal': {
    audit: 'business-only',
    feed: false,
    retentionDays: null,
  },
  'artifact.move': { audit: 'business-only', feed: false, retentionDays: null },
  'audit_log.export': {
    audit: 'business-only',
    feed: false,
    retentionDays: AUDIT_ACCESS_RETENTION_DAYS,
  },
  'audit_log.view': {
    audit: 'business-only',
    feed: false,
    retentionDays: AUDIT_ACCESS_RETENTION_DAYS,
  },
  'auth.sign_in': {
    audit: 'business-only',
    feed: false,
    retentionDays: AUDIT_ACCESS_RETENTION_DAYS,
  },
  'auth.sign_in_failed': {
    audit: 'business-only',
    feed: false,
    retentionDays: AUDIT_ACCESS_RETENTION_DAYS,
  },
  'auth.sign_out': {
    audit: 'business-only',
    feed: false,
    retentionDays: AUDIT_ACCESS_RETENTION_DAYS,
  },
  'link.expiry.change': {
    audit: 'business-only',
    feed: false,
    retentionDays: null,
  },
  'member.add': { audit: 'business-only', feed: false, retentionDays: null },
  'project.audience.change': {
    audit: 'business-only',
    feed: false,
    retentionDays: null,
  },
  'project.member.add': {
    audit: 'business-only',
    feed: false,
    retentionDays: null,
  },
  'project.member.remove': {
    audit: 'business-only',
    feed: false,
    retentionDays: null,
  },
  'project.member.role_change': {
    audit: 'business-only',
    feed: false,
    retentionDays: null,
  },
  'share.grant': { audit: 'business-only', feed: false, retentionDays: null },
  'share.revoke': { audit: 'business-only', feed: false, retentionDays: null },
} as const satisfies Record<ActivityType, ActivityKind>

type Kinds = typeof ACTIVITY_KINDS

export type FeedActivityType = {
  [Type in ActivityType]: Kinds[Type]['feed'] extends true ? Type : never
}[ActivityType]

export type AuditLogType = {
  [Type in ActivityType]: Kinds[Type]['audit'] extends null ? never : Type
}[ActivityType]

const TYPES = Object.keys(ACTIVITY_KINDS) as ActivityType[]

export const FEED_ACTIVITY_TYPES = TYPES.filter(
  (type): type is FeedActivityType => ACTIVITY_KINDS[type].feed,
)

export const AUDIT_ACTIVITY_TYPES = TYPES.filter(
  (type) => ACTIVITY_KINDS[type].audit === 'every-workspace',
)

export const RETAINED_ACTIVITY_TYPES = TYPES.flatMap((type) => {
  const days = ACTIVITY_KINDS[type].retentionDays
  return days === null ? [] : [{ type, days }]
})
