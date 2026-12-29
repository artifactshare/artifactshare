import type {
  AgentApproval,
  DeviceVerifyResponse,
  PublisherApproval,
} from '@artifactshare/contract'
import { z } from 'zod'
import type { McpAccess } from '~/lib/mcp-connection'
import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import { createAuthClient } from 'better-auth/react'
import {
  deviceAuthorizationClient,
  emailOTPClient,
} from 'better-auth/client/plugins'

// Copies of the contract's PublisherClientNameSchema and
// PublisherApprovalSchema. The copy exists so the sign-in, consent and device
// routes do not pull the contract into their browser chunk, which
// auth-client.test.ts holds them to; auth-client-contract-parity.test.ts fails
// when the copy and the contract stop agreeing on an input.
const publisherClientNameSchema = z
  .string()
  .transform((value) => value.trim().normalize('NFC'))
  .refine(
    (value) =>
      Array.from(value).length >= 1 &&
      Array.from(value).length <= 100 &&
      /^[\p{L}\p{M}\p{N} ._()-]+$/u.test(value) &&
      !/\p{Default_Ignorable_Code_Point}/u.test(value) &&
      /[\p{L}\p{N}._()-]/u.test(value),
    'Use 1–100 letters, marks, numbers, spaces, or ._-()',
  )

const publisherApprovalSchema = z.object({
  preset: z.literal('publisher'),
  requestedName: publisherClientNameSchema,
  clients: z.array(
    z.object({ id: z.string().min(1), name: publisherClientNameSchema }),
  ),
})

// baseURL を省くと現在の origin にフォールバックする (localhost dev / 本番同一)。
// authClient 自体は export しない: oauth-provider プラグインの推論型がポータブル
// でないため (TS2883)。必要なアクションだけを名前付きで切り出す。
const authClient = createAuthClient({
  plugins: [
    oauthProviderClient(),
    deviceAuthorizationClient(),
    emailOTPClient(),
  ],
})

export const { signIn, signOut } = authClient

/**
 * Every Better Auth call resolves with this envelope instead of rejecting on an
 * HTTP error, so a present `error` is how an endpoint says no and a rejection
 * means the request never got an answer at all. `error` is null on success,
 * `status` is the HTTP status of a refusal, and `code` is the Better Auth error
 * code. `data` defaults to `unknown` because nothing validates the body on the
 * way in, so each screen reads the fields it needs and treats the rest as
 * unavailable.
 */
export type AuthFetchResult<TData = unknown> = {
  data?: TData | null
  error?: {
    code?: string
    message?: string
    status?: number
    statusText?: string
  } | null
}

export function sendSignInOtp(email: string): Promise<AuthFetchResult> {
  return authClient.emailOtp.sendVerificationOtp({
    email,
    type: 'sign-in',
  }) as Promise<AuthFetchResult>
}

export function signInWithOtp(
  email: string,
  otp: string,
  name: string,
): Promise<AuthFetchResult> {
  return authClient.signIn.emailOtp({
    email,
    otp,
    name,
  }) as Promise<AuthFetchResult>
}

export function oauthConsent(accept: boolean): Promise<AuthFetchResult> {
  return authClient.oauth2.consent({ accept })
}

export async function loadMcpAccess(clientId: string): Promise<McpAccess> {
  const response = await fetch(
    `/api/mcp/connection-access?${new URLSearchParams({ client_id: clientId })}`,
  )
  if (!response.ok) throw new Error('MCP access was not loaded')
  const body = (await response.json()) as { access: McpAccess }
  return body.access
}

export async function chooseMcpAccess(clientId: string, access: McpAccess) {
  const response = await fetch('/api/mcp/connection-access', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientId, access }),
  })
  if (!response.ok) throw new Error('MCP access was not stored')
}

export function oauthClientInfo(clientId: string): Promise<AuthFetchResult> {
  return authClient.$fetch('/oauth2/public-client', {
    method: 'GET',
    query: { client_id: clientId },
  })
}

export function deviceVerify(
  userCode: string,
): Promise<AuthFetchResult<DeviceVerifyResponse>> {
  return authClient.$fetch<DeviceVerifyResponse>('/device', {
    method: 'GET',
    query: { user_code: userCode },
  })
}

export function deviceApprove(
  userCode: string,
  projectId?: string,
  publisher?:
    | { mode: 'create-new' }
    | { mode: 'continue-existing'; client_id: string },
): Promise<AuthFetchResult> {
  return authClient.$fetch('/device/approve', {
    method: 'POST',
    body: {
      userCode,
      project_id: projectId,
      ...(publisher ? { publisher } : {}),
    },
  })
}

export function deviceDeny(userCode: string): Promise<AuthFetchResult> {
  return authClient.$fetch('/device/deny', {
    method: 'POST',
    body: { userCode },
  })
}

export async function loadDeviceAgentApproval(
  userCode: string,
): Promise<AgentApproval | PublisherApproval | null> {
  const response = await fetch(
    `/api/cli/device-approval?user_code=${encodeURIComponent(userCode)}`,
    { headers: { accept: 'application/json' } },
  )
  if (!response.ok) throw new Error('Unable to load approval context')
  const body = (await response.json()) as {
    agentApproval?: unknown
    publisherApproval?: unknown
  }
  if (body.publisherApproval)
    return publisherApprovalSchema.parse(body.publisherApproval)
  const approval = body.agentApproval
  if (!approval || typeof approval !== 'object') return null
  return approval as AgentApproval
}

export async function switchAccountOnCurrentPage(): Promise<boolean> {
  const { error } = (await signOut()) as AuthFetchResult
  if (error) return false
  signInToCurrentPage()
  return true
}

export function signInToCurrentPage(): void {
  const next =
    typeof window !== 'undefined'
      ? window.location.pathname + window.location.search
      : '/'
  window.location.href = `/sign-in?next=${encodeURIComponent(next)}`
}
