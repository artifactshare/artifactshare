import { sql, type RawBuilder } from 'kysely'
import {
  PLAN_PROJECT_LIMITS,
  PLAN_STORAGE_QUOTA_BYTES,
  type BillingPlan,
} from './billing-prices'
import { isPaidPlan, normalizePlan } from './plan-tier'

export { PLAN_STORAGE_QUOTA_BYTES }
export type { BillingPlan }

export const ACTIVE_SUBSCRIPTION_STATUSES = [
  'active',
  'trialing',
  'past_due',
] as const

const ACTIVE_STATUS_SET: ReadonlySet<string> = new Set(
  ACTIVE_SUBSCRIPTION_STATUSES,
)

export function isActiveSubscriptionStatus(status: string): boolean {
  return ACTIVE_STATUS_SET.has(status)
}

export function allowsStorageOverage(
  plan: BillingPlan | null | undefined,
  subscriptionStatus: string,
): boolean {
  return isActiveSubscriptionStatus(subscriptionStatus) && isPaidPlan(plan)
}

export function projectLimitForPlan(
  plan: BillingPlan | null | undefined,
): number | null {
  return PLAN_PROJECT_LIMITS[normalizePlan(plan)]
}

export function storageQuotaForPlan(
  plan: BillingPlan | null | undefined,
): number {
  return PLAN_STORAGE_QUOTA_BYTES[normalizePlan(plan)]
}

export function workspaceStorageQuotaBytes(workspace: {
  plan: BillingPlan
  self_upload_enabled: number
}): number {
  return workspace.self_upload_enabled === 0
    ? 0
    : storageQuotaForPlan(workspace.plan)
}

export function workspaceStorageQuotaSql(table: string): RawBuilder<number> {
  const plans = Object.entries(PLAN_STORAGE_QUOTA_BYTES).map(
    ([plan, bytes]) =>
      sql`WHEN ${sql.ref(`${table}.plan`)} = ${sql.lit(plan)} THEN ${sql.lit(bytes)}`,
  )
  return sql<number>`(CASE WHEN ${sql.ref(`${table}.self_upload_enabled`)} = 0 THEN 0 ${sql.join(plans, sql` `)} ELSE ${sql.lit(PLAN_STORAGE_QUOTA_BYTES.free)} END)`
}
