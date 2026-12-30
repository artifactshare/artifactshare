// A form submitted before the client hydrates is a plain document POST. The
// returned page must show its result where a hydrated submission would.
import type { DatabaseSync } from 'node:sqlite'
import type { ComponentProps, ReactElement } from 'react'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { UNSAFE_withComponentProps, type ActionFunction } from 'react-router'
import { expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { documentPost, documentRequestHandler } from '~/test/document-request'
import { routeContext } from '~/test/route-args'
import * as general from './_content/general'
import * as tokens from './_content/tokens'
import * as billing from './_content/billing'
import * as settingsLayout from './_layout'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const viewer = sessionUser({
  id: 'owner',
  workspaceId: 'workspace',
  email: 'owner@example.test',
  name: 'Owner',
})
const { updateWorkspaceName, createApiTokenOnce, stripe } = vi.hoisted(() => ({
  updateWorkspaceName: vi.fn(),
  createApiTokenOnce: vi.fn(),
  stripe: { configured: false, createCheckoutSession: vi.fn() },
}))
vi.mock('~/services/billing/billing.server', async (original) => ({
  ...(await original<typeof import('~/services/billing/billing.server')>()),
  isBillingConfigured: () => stripe.configured,
  createStripeClient: () => ({}),
  createCheckoutSession: stripe.createCheckoutSession,
}))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      BETTER_AUTH_URL: 'https://app.example.test',
      STRIPE_SECRET_KEY: 'local-test-only',
      DB: createD1MockFromSqliteRef(sqliteRef),
    },
  }
})
// The Settings shell's own reads, counted per returned document.
const shellReads = vi.hoisted(() => ({
  shell: vi.fn(async () => ({
    kind: 'team' as const,
    workspace: {
      id: 'workspace',
      name: 'Freshly read workspace',
      hd: null,
      plan: 'team',
      storageUsedBytes: 0,
      storageQuotaBytes: 100000,
    },
    currentUserIsAdmin: true,
    currentUserRole: 'owner' as const,
  })),
}))
vi.mock('./+lib/settings-request.server', () => ({
  loadSettingsShell: shellReads.shell,
}))
vi.mock('~/modules/membership', async (original) => ({
  ...(await original<typeof import('~/modules/membership')>()),
  updateWorkspaceName,
}))
vi.mock('~/modules/access', async (original) => ({
  ...(await original<typeof import('~/modules/access')>()),
  requireWorkspaceOwner: () => ({ kind: 'ok' }),
}))
vi.mock('~/services/api-tokens.server', async (original) => ({
  ...(await original<typeof import('~/services/api-tokens.server')>()),
  createApiTokenOnce,
}))

const workspaceFixture = createMigratedInMemoryDb()
sqliteRef.current = workspaceFixture.sqlite
workspaceFixture.sqlite.exec(`
  INSERT INTO workspaces (
    id, hd, name, created_at, plan, stripe_customer_id,
    stripe_subscription_id, stripe_subscription_status
  ) VALUES (
    'workspace', 'example.test', 'Example workspace',
    '2026-01-01T00:00:00.000Z', 'free', NULL, NULL, 'none'
  );
`)

const shell = {
  kind: 'team',
  currentUserIsAdmin: true,
  currentUserRole: 'owner',
  workspace: {
    id: 'workspace',
    name: 'Example workspace',
    plan: 'free',
    storageUsedBytes: 0,
    storageQuotaBytes: 100000,
  },
}

async function submit(
  path: string,
  Page: () => ReactElement,
  action: ActionFunction,
  fields: Record<string, string>,
) {
  const handle = documentRequestHandler({
    path,
    Page,
    action,
    outletContext: shell,
    context: routeContext({ user: viewer }),
  })
  const response = await handle(
    documentPost('https://app.example.test' + path, fields),
  )
  return { status: response.status, html: await response.text() }
}

const GeneralPage = () => <general.default loaderData={{ owner: null }} />
const generalAction: ActionFunction = (args) =>
  general.action({ ...args, params: {}, pattern: '/settings/general' })
const TokensPage = () => (
  <tokens.default
    loaderData={{
      tokens: [],
      mcpConnections: [],
      appSignIns: [],
      createdToken: null,
      cliFamilies: [],
    }}
  />
)
const tokensAction: ActionFunction = (args) =>
  tokens.action({ ...args, params: {}, pattern: '/settings/tokens' })
const billingAction: ActionFunction = (args) =>
  billing.action({ ...args, params: {}, pattern: '/settings/billing' })

test('General shows a saved name, a name error and an unknown intent in the returned page', async () => {
  updateWorkspaceName.mockResolvedValueOnce({ kind: 'ok' })
  const saved = await submit('/settings/general', GeneralPage, generalAction, {
    intent: 'update-workspace-name',
    workspaceName: 'Renamed',
  })
  expect(saved.status).toBe(200)
  expect(saved.html).toMatch(/<span role="status"[^>]*>.*?Saved<\/span>/s)

  updateWorkspaceName.mockClear()
  const invalid = await submit(
    '/settings/general',
    GeneralPage,
    generalAction,
    { intent: 'update-workspace-name', workspaceName: ' ' },
  )
  expect(invalid.status).toBe(400)
  expect(invalid.html).toMatch(/id="workspace-name"[^>]*aria-invalid="true"/)
  expect(invalid.html).toContain('Enter a display name.')
  expect(updateWorkspaceName).not.toHaveBeenCalled()

  const unknown = await submit(
    '/settings/general',
    GeneralPage,
    generalAction,
    { intent: 'delete-workspace', workspaceName: 'Renamed' },
  )
  expect(unknown.status).toBe(400)
  expect(unknown.html).toMatch(/data-settings-status="invalid"/)
})

test('a native token POST renders Settings with one fresh shell and its result', async () => {
  createApiTokenOnce.mockResolvedValueOnce({
    kind: 'created',
    token: 'as_document_token',
    name: 'Reports',
  })
  shellReads.shell.mockClear()
  const handle = documentRequestHandler({
    path: '/settings/tokens',
    Page: TokensPage,
    action: tokensAction,
    context: routeContext({ user: viewer }),
    layout: {
      loader: (args) =>
        settingsLayout.loader({ ...args, params: {}, pattern: '/settings' }),
      Component: UNSAFE_withComponentProps(settingsLayout.default),
    },
  })
  const response = await handle(
    documentPost('https://app.example.test/settings/tokens', {
      intent: 'create',
      name: 'Reports',
    }),
  )
  const html = await response.text()
  expect(response.status).toBe(200)
  expect(html).toContain('as_document_token')
  // The returned document shows the freshly read shell.
  expect(html).toContain('Freshly read workspace')
  expect(shellReads.shell).toHaveBeenCalledTimes(1)
})

test('API token creation shows the new token or the name error in the returned page', async () => {
  createApiTokenOnce.mockResolvedValueOnce({
    kind: 'created',
    token: 'as_document_token',
    name: 'Reports',
  })
  const created = await submit('/settings/tokens', TokensPage, tokensAction, {
    intent: 'create',
    name: 'Reports',
  })
  expect(created.status).toBe(200)
  expect(created.html).toContain('as_document_token')
  expect(created.html).toContain('Token created: Reports')
  expect(created.html).not.toMatch(/data-settings-status/)

  const missing = await submit('/settings/tokens', TokensPage, tokensAction, {
    intent: 'create',
    name: '',
  })
  expect(missing.status).toBe(400)
  expect(missing.html).toMatch(/id="token-name"[^>]*aria-invalid="true"/)
  expect(missing.html).toContain('Enter a name for the token.')
})

test('Billing sends a started checkout to Stripe', async () => {
  stripe.configured = true
  stripe.createCheckoutSession.mockResolvedValueOnce({
    kind: 'ok',
    url: 'https://checkout.stripe.test/session',
  })
  try {
    const handle = documentRequestHandler({
      path: '/settings/billing',
      Page: () => <billing.default loaderData={billingLoaderData} />,
      action: billingAction,
      outletContext: shell,
      context: routeContext({ user: viewer }),
    })
    const response = await handle(
      documentPost('https://app.example.test/settings/billing', {
        intent: 'checkout',
        plan: 'plus',
        interval: 'monthly',
      }),
    )
    expect(response.status).toBe(302)
    expect(response.headers.get('Location')).toBe(
      'https://checkout.stripe.test/session',
    )
  } finally {
    stripe.configured = false
  }
})

test('Billing shows a checkout it could not start in the returned page', async () => {
  // Stripe is not configured here, so the action rejects every checkout.
  const rejected = await submit(
    '/settings/billing',
    () => <billing.default loaderData={billingLoaderData} />,
    billingAction,
    { intent: 'checkout', plan: 'plus', interval: 'monthly' },
  )
  expect(rejected.status).toBe(409)
  expect(rejected.html).toMatch(/data-settings-status="billing-unavailable"/)
})

const billingLoaderData: ComponentProps<typeof billing.default>['loaderData'] =
  {
    canManage: true,
    billingConfigured: true,
    hasSubscription: false,
    stripeSubscriptionStatus: '',
    defaultCurrency: 'usd',
    initialPlan: 'plus',
    initialInterval: 'monthly',
    activeProjectCount: 0,
    projectLimit: null,
    entryContext: 'default',
    contract: null,
    monthlyEstimate: null,
    showOverageProjection: false,
    includedBytes: 100000,
    overageProjection: null,
    contributorCount: 1,
  }
