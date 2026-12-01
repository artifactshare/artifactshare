import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { z } from 'zod'
import type { UpgradeRequest } from '~/services/upgrade-request.server'
import type { RateLimiter, McpRequestContext } from './identity.server'
import type { UploadPermissionResult } from '~/services/upload/upload-access.server'
import { type Locale, t } from '~/lib/i18n'
import { isSupportedLocale, DEFAULT_LOCALE } from '~/i18n/messages'
import { isVisibility, type ProjectBaseVisibility } from '~/lib/shareable-types'
import { shortVisibilityLabelKey } from '~/lib/visibility-labels'
import { shareableUrl, isProduction, devAppPort } from '~/lib/hosts'
import { env } from 'cloudflare:workers'

export type ToolTextResult = {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

// Keep the established MCP advertisement while validating successful output
// against the shared contract. A pipe would advertise its narrower output
// schema (for example integer offsets or literal true), changing tools/list.
export function mcpOutputField<T extends z.ZodType>(
  advertised: T,
  contract: z.ZodType,
): T {
  return advertised.superRefine((value, context) => {
    const result = contract.safeParse(value)
    if (!result.success) {
      for (const issue of result.error.issues) context.addIssue({ ...issue })
    }
  })
}

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

export const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const

export const PUBLIC_WRITE_ANNOTATIONS = {
  ...WRITE_ANNOTATIONS,
  openWorldHint: true,
} as const

export const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const

export const PUBLIC_DESTRUCTIVE_ANNOTATIONS = {
  ...DESTRUCTIVE_ANNOTATIONS,
  openWorldHint: true,
} as const

export const IDEMPOTENT_WRITE_ANNOTATIONS = {
  ...WRITE_ANNOTATIONS,
  idempotentHint: true,
} as const

export const PUBLIC_IDEMPOTENT_DESTRUCTIVE_ANNOTATIONS = {
  ...PUBLIC_DESTRUCTIVE_ANNOTATIONS,
  idempotentHint: true,
} as const

export function toolDescription(description: string): string {
  return description
}

export function textContent(payload: unknown): ToolTextResult['content'] {
  return [{ type: 'text', text: JSON.stringify(payload, null, 2) }]
}

export function jsonResult(payload: Record<string, unknown>): ToolTextResult {
  return { content: textContent(payload), structuredContent: payload }
}

export function toolError(error: {
  code: string
  message: string
  recoverable_by: 'agent' | 'human'
  hint?: string
  upgrade_request?: UpgradeRequest
  retry_after_seconds?: number
  retry_at?: string
}): ToolTextResult {
  return { isError: true, content: textContent({ error }) }
}

async function rateLimitGuard(
  limiter: RateLimiter | null,
  key: string,
): Promise<ToolTextResult | null> {
  if (!limiter) return null
  try {
    const { success } = await limiter.limit({ key })
    return success ? null : rateLimitError()
  } catch (err) {
    logErrorDiagnostic('mcp_rate_limit_failed', err)
    return null
  }
}

export function perUserLimit(
  ctx: McpRequestContext,
): Promise<ToolTextResult | null> {
  return rateLimitGuard(
    ctx.rateLimiters.perUser,
    `mcp:user:${ctx.identity.userId}`,
  )
}

export function perWorkspaceLimit(
  ctx: McpRequestContext,
  workspaceId: string,
): Promise<ToolTextResult | null> {
  return rateLimitGuard(ctx.rateLimiters.perWorkspace, `mcp:ws:${workspaceId}`)
}

function rateLimitError(): ToolTextResult {
  return toolError({
    code: 'rate-limited',
    message: 'Too many requests in a short time.',
    recoverable_by: 'agent',
    hint: 'Wait a moment before trying again.',
  })
}

export function unresolvedUserError(): ToolTextResult {
  return toolError({
    code: 'workspace-unresolved',
    message: 'Could not resolve your workspace from this connection.',
    recoverable_by: 'human',
    hint: 'Reconnect the connector and sign in with Google again.',
  })
}

export function artifactNotViewableError(): ToolTextResult {
  return toolError({
    code: 'not-found',
    message: 'No artifact with that id is visible to you.',
    recoverable_by: 'agent',
    hint: 'Check the id, or call list_artifacts for the ids you own.',
  })
}

export function permissionError(
  permission: Extract<UploadPermissionResult, { kind: 'self-upload-disabled' }>,
): ToolTextResult {
  return toolError({
    code: permission.kind,
    message:
      'This account can view and comment, but cannot publish its own files.',
    recoverable_by: 'human',
    hint: 'Sign in with Google or Microsoft on the Artifact Share website to create an upload-enabled workspace.',
  })
}

export function scopeLabel(visibility: string, locale: string | null): string {
  const lang: Locale = isSupportedLocale(locale) ? locale : DEFAULT_LOCALE
  return isVisibility(visibility)
    ? t(lang, shortVisibilityLabelKey(visibility))
    : visibility
}

export function projectScopeLabel(
  baseVisibility: ProjectBaseVisibility,
  locale: string | null,
): string {
  const lang: Locale = isSupportedLocale(locale) ? locale : DEFAULT_LOCALE
  return t(
    lang,
    baseVisibility === 'private'
      ? 'project.shareScope.private'
      : 'project.shareScope.workspace',
  )
}

export function shareUrl(
  baseUrl: string,
  id: string,
  visibility: string,
): string {
  return shareableUrl(
    baseUrl,
    id,
    visibility,
    isProduction(env),
    devAppPort(env),
  )
}
