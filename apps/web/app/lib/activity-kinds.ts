import type { DB } from '~/types/db'

type ActivityType = DB['activities']['type']

type ActivityKind =
  | { audit: true; feed: false; retentionDays: null }
  | { audit: false; feed: boolean; retentionDays: number | null }

const ACTIVITY_KINDS = {
  artifact_created: { audit: false, feed: true, retentionDays: null },
  version_published: { audit: false, feed: true, retentionDays: null },
  comment_posted: { audit: false, feed: true, retentionDays: null },
  artifact_viewed: { audit: false, feed: true, retentionDays: 90 },
  visibility_changed: { audit: false, feed: false, retentionDays: null },
  link_reported: { audit: false, feed: false, retentionDays: 90 },
  link_suspended: { audit: false, feed: false, retentionDays: null },
  link_resumed: { audit: false, feed: false, retentionDays: null },
  link_appealed: { audit: false, feed: false, retentionDays: 90 },
  'access_request.approved': { audit: true, feed: false, retentionDays: null },
  'access_request.created': { audit: true, feed: false, retentionDays: null },
  'access_request.email.failed': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'access_request.email.succeeded': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'access_request.rejected': { audit: true, feed: false, retentionDays: null },
  'access_request.slack.failed': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'access_request.slack.succeeded': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'admin.grant': { audit: true, feed: false, retentionDays: null },
  'admin.revoke': { audit: true, feed: false, retentionDays: null },
  'artifact.delete': { audit: true, feed: false, retentionDays: null },
  'artifact.publisher_adopted': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'assets.transfer': { audit: true, feed: false, retentionDays: null },
  'bot.cancel': { audit: true, feed: false, retentionDays: null },
  'bot.create': { audit: true, feed: false, retentionDays: null },
  'bot.credential.reissue': { audit: true, feed: false, retentionDays: null },
  'bot.destinations.update': { audit: true, feed: false, retentionDays: null },
  'bot.owner.transfer': { audit: true, feed: false, retentionDays: null },
  'bot.project.remove': { audit: true, feed: false, retentionDays: null },
  'bot.stop': { audit: true, feed: false, retentionDays: null },
  'cli.refresh_credential.issue': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'cli.refresh_credential.revoke': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'cli.refresh_credential.rotate': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'cli.refresh_credential.use_legacy': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'member.remove': { audit: true, feed: false, retentionDays: null },
  'member.restore': { audit: true, feed: false, retentionDays: null },
  'owner.transfer': { audit: true, feed: false, retentionDays: null },
  'plan.change': { audit: true, feed: false, retentionDays: null },
  'shareable.link.reopen': { audit: true, feed: false, retentionDays: null },
  'shareable.link.resume': { audit: true, feed: false, retentionDays: null },
  'shareable.link.suspend': { audit: true, feed: false, retentionDays: null },
  'skill.default.clear': { audit: true, feed: false, retentionDays: null },
  'skill.default.set': { audit: true, feed: false, retentionDays: null },
  'skill.maintainer.add': { audit: true, feed: false, retentionDays: null },
  'skill.maintainer.remove': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'skill.owner.transfer': { audit: true, feed: false, retentionDays: null },
  'skill.version.publish': { audit: true, feed: false, retentionDays: null },
  'skill.visibility.change': { audit: true, feed: false, retentionDays: null },
  'workspace.external_access.change': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'workspace.integration.apply': {
    audit: true,
    feed: false,
    retentionDays: null,
  },
  'artifact.list': { audit: false, feed: false, retentionDays: 400 },
  'artifact.publish': { audit: false, feed: false, retentionDays: 400 },
  'artifact.read': { audit: false, feed: false, retentionDays: 400 },
  'artifact.search': { audit: false, feed: false, retentionDays: 400 },
  'artifact.update': { audit: false, feed: false, retentionDays: 400 },
  'comment.post': { audit: false, feed: false, retentionDays: 400 },
} as const satisfies Record<ActivityType, ActivityKind>

type Kinds = typeof ACTIVITY_KINDS

export type FeedActivityType = {
  [Type in ActivityType]: Kinds[Type]['feed'] extends true ? Type : never
}[ActivityType]

const TYPES = Object.keys(ACTIVITY_KINDS) as ActivityType[]

export const FEED_ACTIVITY_TYPES = TYPES.filter(
  (type): type is FeedActivityType => ACTIVITY_KINDS[type].feed,
)

export const RETAINED_ACTIVITY_TYPES = TYPES.flatMap((type) => {
  const days = ACTIVITY_KINDS[type].retentionDays
  return days === null ? [] : [{ type, days }]
})
