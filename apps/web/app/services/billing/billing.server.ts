import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import type { Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import Stripe from 'stripe'
import type { Locale } from '~/i18n/messages'
import {
  isActiveSubscriptionStatus,
  type BillingPlan,
} from '~/lib/billing-plan.server'
import { nowIso } from '~/lib/datetime'
import { isPaidPlan } from '~/lib/plan-tier'
import type { DB } from '~/types/db'
import { defaultBillingCurrency } from '~/lib/billing-prices'
import type { OverageProjection } from '~/services/billing/billing-usage.server'

export type BillingInterval = 'monthly' | 'yearly'
export type CheckoutPlan = 'plus' | 'team'
export type CheckoutCurrency = 'jpy' | 'usd'

export function resolveCheckoutCurrency(country: unknown): CheckoutCurrency {
  return defaultBillingCurrency(country)
}

export function parseCheckoutCurrency(
  value: string | null | undefined,
): CheckoutCurrency | null {
  if (value === 'jpy' || value === 'usd') return value
  return null
}

export function parseCheckoutPlan(
  value: string | null | undefined,
): CheckoutPlan | null {
  if (value === 'plus' || value === 'team') return value
  return null
}

export function parseBillingInterval(
  value: string | null | undefined,
): BillingInterval | null {
  if (value === 'monthly' || value === 'yearly') return value
  return null
}

export type StripePrices = {
  plusMonthly: string
  plusYearly: string
  teamMonthly: string
  teamYearly: string
}

export type BillingEnv = {
  STRIPE_SECRET_KEY?: string
  STRIPE_PRICE_PLUS_MONTHLY: string
  STRIPE_PRICE_PLUS_YEARLY: string
  STRIPE_PRICE_TEAM_MONTHLY: string
  STRIPE_PRICE_TEAM_YEARLY: string
  STRIPE_PRODUCT_STORAGE_OVERAGE: string
  STRIPE_PORTAL_CONFIGURATION: string
}

type BillingMutationResult =
  | { kind: 'ok'; url: string }
  | { kind: 'portal'; url: string }
  | { kind: 'forbidden' }
  | { kind: 'invalid' }
  | { kind: 'already-subscribed' }
  | { kind: 'no-subscription' }
  | { kind: 'checkout-in-progress' }
  | { kind: 'external-failed' }

export type WorkspaceBillingRow = {
  id: string
  plan: BillingPlan
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  stripe_subscription_status: string
}

export function createStripeClient(env: BillingEnv): Stripe {
  if (!env.STRIPE_SECRET_KEY) {
    throw new Error('Missing STRIPE_SECRET_KEY')
  }
  return new Stripe(env.STRIPE_SECRET_KEY, {
    httpClient: Stripe.createFetchHttpClient(),
  })
}

export function resolveStripePrices(env: BillingEnv): StripePrices {
  return {
    plusMonthly: env.STRIPE_PRICE_PLUS_MONTHLY,
    plusYearly: env.STRIPE_PRICE_PLUS_YEARLY,
    teamMonthly: env.STRIPE_PRICE_TEAM_MONTHLY,
    teamYearly: env.STRIPE_PRICE_TEAM_YEARLY,
  }
}

export function isBillingConfigured(env: BillingEnv): boolean {
  const prices = resolveStripePrices(env)
  return Boolean(
    env.STRIPE_SECRET_KEY &&
    prices.plusMonthly &&
    prices.plusYearly &&
    prices.teamMonthly &&
    prices.teamYearly &&
    env.STRIPE_PRODUCT_STORAGE_OVERAGE &&
    env.STRIPE_PORTAL_CONFIGURATION,
  )
}

export function planForPriceId(
  priceId: string,
  prices: StripePrices,
): BillingPlan | null {
  if (priceId === prices.plusMonthly || priceId === prices.plusYearly) {
    return 'plus'
  }
  if (priceId === prices.teamMonthly || priceId === prices.teamYearly) {
    return 'team'
  }
  return null
}

export function fixedPriceIdForPlan(
  plan: CheckoutPlan,
  interval: BillingInterval,
  prices: StripePrices,
): string {
  if (plan === 'plus') {
    return interval === 'monthly' ? prices.plusMonthly : prices.plusYearly
  }
  return interval === 'monthly' ? prices.teamMonthly : prices.teamYearly
}

export function allFixedPriceIds(prices: StripePrices): Set<string> {
  return new Set([
    prices.plusMonthly,
    prices.plusYearly,
    prices.teamMonthly,
    prices.teamYearly,
  ])
}

export async function ensureStripeCustomer(
  db: Kysely<DB>,
  stripe: Stripe,
  workspace: Pick<WorkspaceBillingRow, 'id' | 'stripe_customer_id'>,
  locale: Locale,
): Promise<string> {
  if (workspace.stripe_customer_id) return workspace.stripe_customer_id

  const customer = await stripe.customers.create({
    metadata: { workspace_id: workspace.id },
    preferred_locales: [locale],
  })

  const update = await db
    .updateTable('workspaces')
    .set({ stripe_customer_id: customer.id })
    .where('id', '=', workspace.id)
    .where('stripe_customer_id', 'is', null)
    .executeTakeFirst()

  if (Number(update.numUpdatedRows ?? 0n) === 0) {
    const row = await db
      .selectFrom('workspaces')
      .select('stripe_customer_id')
      .where('id', '=', workspace.id)
      .executeTakeFirstOrThrow()

    if (row.stripe_customer_id) {
      console.error('billing_customer_create_race', {
        workspace_id: workspace.id,
        orphan_customer_id: customer.id,
        winner_customer_id: row.stripe_customer_id,
      })
      return row.stripe_customer_id
    }
  }

  return customer.id
}

// Statuses in which a subscription can still be charged without a new
// Checkout. `incomplete` turns active once its first invoice is paid, and
// `unpaid` still creates invoices that can be paid later. `canceled` and
// `incomplete_expired` are final, and `paused` creates no invoices.
const BILLABLE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'incomplete',
] satisfies Stripe.Subscription.Status[])

export async function createCheckoutSession(
  db: Kysely<DB>,
  stripe: Stripe,
  env: BillingEnv,
  workspace: WorkspaceBillingRow,
  plan: CheckoutPlan,
  interval: BillingInterval,
  origin: string,
  currency: CheckoutCurrency,
  locale: Locale,
): Promise<BillingMutationResult> {
  if (isPaidPlan(workspace.plan)) {
    return { kind: 'already-subscribed' }
  }

  const prices = resolveStripePrices(env)
  const fixedPriceId = fixedPriceIdForPlan(plan, interval, prices)
  if (!fixedPriceId) return { kind: 'invalid' }

  const leaseToken = await acquireCheckoutLease(db, workspace.id)
  if (!leaseToken) return { kind: 'checkout-in-progress' }

  try {
    const current = await db
      .selectFrom('workspaces')
      .select(['plan', 'stripe_customer_id'])
      .where('id', '=', workspace.id)
      .executeTakeFirstOrThrow()
    if (isPaidPlan(current.plan)) return { kind: 'already-subscribed' }

    const existingCustomer = current.stripe_customer_id
    if (existingCustomer) {
      const open = await stripe.checkout.sessions.list({
        customer: existingCustomer,
        status: 'open',
        limit: 100,
      })
      // Expire before reading subscriptions: a session that completes in
      // between then either fails to expire or shows up in the list below.
      await Promise.all(
        open.data.map((session) => stripe.checkout.sessions.expire(session.id)),
      )
      const subscriptions = await stripe.subscriptions.list({
        customer: existingCustomer,
        limit: 100,
      })
      if (
        subscriptions.data.some((subscription) =>
          BILLABLE_SUBSCRIPTION_STATUSES.has(subscription.status),
        )
      ) {
        return createPortalSession(stripe, env, existingCustomer, origin)
      }
    }

    const customerId = await ensureStripeCustomer(
      db,
      stripe,
      { id: workspace.id, stripe_customer_id: existingCustomer },
      locale,
    )
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      currency,
      locale,
      customer: customerId,
      client_reference_id: workspace.id,
      subscription_data: {
        metadata: { workspace_id: workspace.id },
      },
      line_items: [{ price: fixedPriceId, quantity: 1 }],
      automatic_tax: { enabled: true },
      customer_update: { address: 'auto' },
      billing_address_collection: 'required',
      // Stripe fills in {CHECKOUT_SESSION_ID}, so the return can sync this
      // Checkout's subscription before the page reads the plan.
      success_url: `${origin}/settings/billing?status=checkout-success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/settings/billing?status=checkout-cancelled`,
    })

    if (!session.url) return { kind: 'external-failed' }
    return { kind: 'ok', url: session.url }
  } catch (error) {
    logErrorDiagnostic('billing_checkout_session_create_failed', error)
    return { kind: 'external-failed' }
  } finally {
    await releaseCheckoutLease(db, workspace.id, leaseToken)
  }
}

const CHECKOUT_LEASE_MS = 60_000

async function acquireCheckoutLease(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<string | null> {
  const token = nanoid()
  const now = nowIso()
  const update = await db
    .updateTable('workspaces')
    .set({
      checkout_lease_token: token,
      checkout_lease_expires_at: new Date(
        Date.now() + CHECKOUT_LEASE_MS,
      ).toISOString(),
    })
    .where('id', '=', workspaceId)
    .where((eb) =>
      eb.or([
        eb('checkout_lease_token', 'is', null),
        eb('checkout_lease_expires_at', '<', now),
      ]),
    )
    .executeTakeFirst()
  return Number(update.numUpdatedRows ?? 0n) === 1 ? token : null
}

async function releaseCheckoutLease(
  db: Kysely<DB>,
  workspaceId: string,
  token: string,
): Promise<void> {
  try {
    await db
      .updateTable('workspaces')
      .set({ checkout_lease_token: null, checkout_lease_expires_at: null })
      .where('id', '=', workspaceId)
      .where('checkout_lease_token', '=', token)
      .execute()
  } catch (error) {
    logErrorDiagnostic('billing_checkout_lease_release_failed', error)
  }
}

export async function createPortalSession(
  stripe: Stripe,
  env: BillingEnv,
  customerId: string,
  origin: string,
): Promise<BillingMutationResult> {
  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      configuration: env.STRIPE_PORTAL_CONFIGURATION,
      return_url: `${origin}/settings/billing`,
    })
    if (!session.url) return { kind: 'external-failed' }
    return { kind: 'portal', url: session.url }
  } catch (error) {
    logErrorDiagnostic('billing_portal_session_create_failed', error)
    return { kind: 'external-failed' }
  }
}

export type SubscriptionContract = {
  plan: CheckoutPlan
  interval: BillingInterval
  currency: CheckoutCurrency | null
  amount: number | null
  renewsAt: string | null
  cancelAtPeriodEnd: boolean
}

export type MonthlyEstimate = {
  currency: CheckoutCurrency
  planAmount: number
  overageAmount: number
  totalAmount: number
  planCharge: 'billed' | 'unpaid' | 'upcoming' | 'none'
  cancelAtPeriodEnd: boolean
  planDate: string
  overageGb: number
  overageEnabled: boolean
}

function subtractContractInterval(date: Date, interval: BillingInterval): Date {
  const year =
    interval === 'yearly' || date.getUTCMonth() === 0
      ? date.getUTCFullYear() - 1
      : date.getUTCFullYear()
  const month =
    interval === 'yearly' ? date.getUTCMonth() : (date.getUTCMonth() + 11) % 12
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(date.getUTCDate(), lastDay),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  )
}

export function resolveMonthlyEstimate(
  contract: SubscriptionContract | null,
  projection: OverageProjection | null,
  now: Date,
  allowsOverage = true,
  subscriptionStatus: string | null = null,
): MonthlyEstimate | null {
  if (
    !contract?.currency ||
    contract.amount === null ||
    !contract.renewsAt ||
    !projection
  )
    return null
  const renewsAt = new Date(contract.renewsAt)
  if (Number.isNaN(renewsAt.getTime())) return null
  const month = now.toISOString().slice(0, 7)
  const start = subtractContractInterval(renewsAt, contract.interval)
  const startInMonth = start.toISOString().slice(0, 7) === month
  const renewsInMonth = renewsAt.toISOString().slice(0, 7) === month
  const planCharge = startInMonth
    ? subscriptionStatus === 'past_due'
      ? 'unpaid'
      : 'billed'
    : renewsInMonth && !contract.cancelAtPeriodEnd
      ? 'upcoming'
      : 'none'
  const planIncluded = planCharge !== 'none'
  const roundAmount = (value: number) =>
    contract.currency === 'jpy'
      ? Math.round(value)
      : Math.round(value * 100) / 100
  const overageAmount = allowsOverage
    ? roundAmount(
        contract.currency === 'jpy'
          ? projection.projectedOverageJpy
          : projection.projectedOverageUsd,
      )
    : 0
  return {
    currency: contract.currency,
    planAmount: planIncluded ? contract.amount : 0,
    overageAmount,
    totalAmount: roundAmount(
      (planIncluded ? contract.amount : 0) + overageAmount,
    ),
    planCharge,
    cancelAtPeriodEnd: contract.cancelAtPeriodEnd,
    planDate: (startInMonth ? start : renewsAt).toISOString(),
    overageGb: projection.projectedOverageGb,
    overageEnabled: allowsOverage,
  }
}

function displayAmount(currency: CheckoutCurrency, unitAmount: number): number {
  return currency === 'jpy' ? unitAmount : unitAmount / 100
}

function intervalForPriceId(
  priceId: string,
  prices: StripePrices,
): BillingInterval | null {
  if (priceId === prices.plusMonthly || priceId === prices.teamMonthly) {
    return 'monthly'
  }
  if (priceId === prices.plusYearly || priceId === prices.teamYearly) {
    return 'yearly'
  }
  return null
}

export async function loadSubscriptionContract(
  stripe: Stripe,
  env: BillingEnv,
  subscriptionId: string,
): Promise<SubscriptionContract | null> {
  const prices = resolveStripePrices(env)
  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['items.data.price.currency_options'],
    })
    const fixedPriceIds = allFixedPriceIds(prices)
    const fixedItem = subscription.items.data.find((item) =>
      fixedPriceIds.has(item.price.id),
    )
    if (!fixedItem) return null

    const plan = planForPriceId(fixedItem.price.id, prices)
    const interval = intervalForPriceId(fixedItem.price.id, prices)
    if (!plan || plan === 'free' || !interval) return null

    const currency = parseCheckoutCurrency(subscription.currency)
    let amount: number | null = null
    if (currency) {
      if (fixedItem.price.currency === currency) {
        amount =
          fixedItem.price.unit_amount === null
            ? null
            : displayAmount(currency, fixedItem.price.unit_amount)
      } else {
        const option = fixedItem.price.currency_options?.[currency]
        amount =
          option?.unit_amount === null || option?.unit_amount === undefined
            ? null
            : displayAmount(currency, option.unit_amount)
      }
    }

    return {
      plan,
      interval,
      currency,
      amount,
      renewsAt: fixedItem.current_period_end
        ? new Date(fixedItem.current_period_end * 1000).toISOString()
        : null,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
    }
  } catch (error) {
    logErrorDiagnostic('billing_subscription_contract_load_failed', error)
    return null
  }
}

export type PlanChangePreview =
  | {
      kind: 'ok'
      currency: CheckoutCurrency | null
      prorationAmount: number | null
      nextInvoiceAt: string | null
    }
  | { kind: 'no-subscription' }
  | { kind: 'invalid' }
  | { kind: 'external-failed' }

export async function previewPlanChange(
  stripe: Stripe,
  env: BillingEnv,
  workspace: WorkspaceBillingRow,
  plan: CheckoutPlan,
  interval: BillingInterval,
): Promise<PlanChangePreview> {
  if (
    !workspace.stripe_subscription_id ||
    !isActiveSubscriptionStatus(workspace.stripe_subscription_status)
  ) {
    return { kind: 'no-subscription' }
  }
  const prices = resolveStripePrices(env)
  const nextFixedPriceId = fixedPriceIdForPlan(plan, interval, prices)

  try {
    const subscription = await stripe.subscriptions.retrieve(
      workspace.stripe_subscription_id,
    )
    const fixedPriceIds = allFixedPriceIds(prices)
    const fixedItem = subscription.items.data.find((item) =>
      fixedPriceIds.has(item.price.id),
    )
    if (!fixedItem) return { kind: 'external-failed' }
    if (fixedItem.price.id === nextFixedPriceId) return { kind: 'invalid' }

    // proration_date で「この変更が生む調整行」を特定する (保留中の別変更の
    // proration 行を合計に混ぜない)。
    const prorationDate = Math.floor(Date.now() / 1000)
    const invoice = await stripe.invoices.createPreview({
      subscription: subscription.id,
      subscription_details: {
        items: [{ id: fixedItem.id, price: nextFixedPriceId }],
        proration_behavior: 'always_invoice',
        proration_date: prorationDate,
      },
    })
    const currency = parseCheckoutCurrency(invoice.currency)
    const prorationTotal = invoice.lines.data
      .filter(
        (line) =>
          (line.parent?.subscription_item_details?.proration === true ||
            line.parent?.invoice_item_details?.proration === true) &&
          line.period?.start === prorationDate,
      )
      .reduce((sum, line) => sum + line.amount, 0)
    const linesComplete = invoice.lines.has_more !== true
    const nextInvoiceEpoch = invoice.next_payment_attempt ?? invoice.period_end
    return {
      kind: 'ok',
      currency,
      prorationAmount:
        currency && linesComplete
          ? displayAmount(currency, prorationTotal)
          : null,
      nextInvoiceAt: nextInvoiceEpoch
        ? new Date(nextInvoiceEpoch * 1000).toISOString()
        : null,
    }
  } catch (error) {
    logErrorDiagnostic('billing_plan_change_preview_failed', error)
    return { kind: 'external-failed' }
  }
}

export async function changePlan(
  stripe: Stripe,
  env: BillingEnv,
  workspace: WorkspaceBillingRow,
  plan: CheckoutPlan,
  interval: BillingInterval,
): Promise<
  Exclude<BillingMutationResult, { url: string }> | { kind: 'accepted' }
> {
  if (
    !workspace.stripe_subscription_id ||
    !isActiveSubscriptionStatus(workspace.stripe_subscription_status)
  ) {
    return { kind: 'no-subscription' }
  }

  const prices = resolveStripePrices(env)
  const nextFixedPriceId = fixedPriceIdForPlan(plan, interval, prices)
  if (!nextFixedPriceId) return { kind: 'invalid' }

  try {
    const subscription = await stripe.subscriptions.retrieve(
      workspace.stripe_subscription_id,
      { expand: ['items.data.price'] },
    )

    const fixedPriceIds = allFixedPriceIds(prices)
    const fixedItem = subscription.items.data.find((item) =>
      fixedPriceIds.has(item.price.id),
    )
    if (!fixedItem) return { kind: 'external-failed' }
    if (fixedItem.price.id === nextFixedPriceId) return { kind: 'invalid' }

    await stripe.subscriptions.update(subscription.id, {
      items: [{ id: fixedItem.id, price: nextFixedPriceId }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'pending_if_incomplete',
    })

    return { kind: 'accepted' }
  } catch (error) {
    logErrorDiagnostic('billing_subscription_update_failed', error)
    return { kind: 'external-failed' }
  }
}
