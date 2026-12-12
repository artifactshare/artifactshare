import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import {
  LINK_EXPIRY_MAX_DAYS,
  LINK_EXPIRY_MIN_DAYS,
  LINK_SHARING_PLAN_DEFAULTS,
  validateLinkExpiryPolicy,
  type LinkExpiryPolicyField,
  type LinkExpiryPolicyInput,
} from './link-sharing-policy'

const EXPIRY_DAYS_INVALID = 'externalAccess.expiry.daysInvalid' satisfies TKey

export const EXPIRY_DAYS_BOUNDS = {
  min: LINK_EXPIRY_MIN_DAYS,
  max: LINK_EXPIRY_MAX_DAYS,
}

const UNLIMITED = 'true'
const daysMessage = { error: EXPIRY_DAYS_INVALID }
const unreadable = { error: 'team.status.invalid' satisfies TKey }

const days = z
  .string(daysMessage)
  .regex(/^\d+$/, daysMessage)
  .transform(Number)
  .pipe(
    z
      .number()
      .min(LINK_EXPIRY_MIN_DAYS, daysMessage)
      .max(LINK_EXPIRY_MAX_DAYS, daysMessage),
  )

const defaultExpiry = z.discriminatedUnion(
  'defaultUnlimited',
  [
    z.object({ defaultUnlimited: z.literal(UNLIMITED) }),
    z.object({
      defaultUnlimited: z.undefined().optional(),
      defaultDays: days,
    }),
  ],
  unreadable,
)

const maxExpiry = z.discriminatedUnion(
  'maxUnlimited',
  [
    z.object({ maxUnlimited: z.literal(UNLIMITED) }),
    z.object({ maxUnlimited: z.undefined().optional(), maxDays: days }),
  ],
  unreadable,
)

export function restoredExpiryDays(
  name: 'defaultDays' | 'maxDays',
  maxDays: string,
): string {
  if (name === 'maxDays') return String(LINK_EXPIRY_MAX_DAYS)
  const maximum = days.safeParse(maxDays)
  return String(
    Math.min(
      LINK_SHARING_PLAN_DEFAULTS.team.linkExpiryDefaultDays,
      maximum.success ? maximum.data : LINK_EXPIRY_MAX_DAYS,
    ),
  )
}

export type ExpiryFieldName =
  | 'defaultDays'
  | 'defaultUnlimited'
  | 'maxDays'
  | 'maxUnlimited'

export function linkExpiryFieldError(
  field: LinkExpiryPolicyField,
  policy: LinkExpiryPolicyInput,
): { name: ExpiryFieldName; message: TKey } {
  if (field === 'max') return { name: 'maxDays', message: EXPIRY_DAYS_INVALID }
  if (field === 'default')
    return { name: 'defaultDays', message: EXPIRY_DAYS_INVALID }
  return policy.linkExpiryDefaultDays === null
    ? {
        name: 'defaultUnlimited',
        message: 'externalAccess.expiry.defaultUnlimitedNeedsNoLimit',
      }
    : { name: 'defaultDays', message: 'externalAccess.expiry.defaultOverMax' }
}

export const externalAccessFormSchema = z
  .intersection(defaultExpiry, maxExpiry)
  .check((ctx) => {
    if (ctx.issues.length > 0) return
    const policy = expiryPolicy(ctx.value)
    const validation = validateLinkExpiryPolicy(policy)
    if (validation.kind === 'ok') return
    const { name, message } = linkExpiryFieldError(validation.field, policy)
    ctx.issues.push({
      code: 'custom',
      input: ctx.value,
      message,
      path: [name],
    })
  })

export function expiryPolicy(
  value: z.output<typeof defaultExpiry> & z.output<typeof maxExpiry>,
): LinkExpiryPolicyInput {
  return {
    linkExpiryDefaultDays: 'defaultDays' in value ? value.defaultDays : null,
    linkExpiryMaxDays: 'maxDays' in value ? value.maxDays : null,
  }
}
