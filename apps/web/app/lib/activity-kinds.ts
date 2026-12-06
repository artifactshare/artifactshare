import type { DB } from '~/types/db'

type ActivityType = DB['activities']['type']

type ActivityKind = { feed: boolean; retentionDays: number | null }

const ACTIVITY_KINDS = {
  artifact_created: { feed: true, retentionDays: null },
  version_published: { feed: true, retentionDays: null },
  comment_posted: { feed: true, retentionDays: null },
  artifact_viewed: { feed: true, retentionDays: 90 },
  visibility_changed: { feed: false, retentionDays: null },
  link_reported: { feed: false, retentionDays: 90 },
  link_suspended: { feed: false, retentionDays: null },
  link_resumed: { feed: false, retentionDays: null },
  link_appealed: { feed: false, retentionDays: 90 },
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
