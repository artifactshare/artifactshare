import { VIOLATION_REPORTER_SCRIPT_BODY } from './reporter.generated.js'
import {
  HELLO_MESSAGE_KIND,
  PARENT_MESSAGE_SOURCE,
  READY_CHECK_MESSAGE_KIND,
} from './reporter-constants.js'
export { MAX_PDF_PAGE_COUNT } from './pdf-page-limits.js'
export {
  VIOLATION_REPORTER_SCRIPT_BODY,
  VIOLATION_REPORTER_SHA256,
} from './reporter.generated.js'
export {
  VIOLATION_REPORTER_MARKER,
  HELLO_MESSAGE_KIND,
  PARENT_MESSAGE_SOURCE,
  READY_CHECK_MESSAGE_KIND,
} from './reporter-constants.js'

export const SANDBOX_READY_CHECK_MESSAGE = {
  source: PARENT_MESSAGE_SOURCE,
  kind: READY_CHECK_MESSAGE_KIND,
} as const
export const SANDBOX_HELLO_MESSAGE = {
  source: PARENT_MESSAGE_SOURCE,
  kind: HELLO_MESSAGE_KIND,
} as const
export const SANDBOX_EXTERNAL_LINK_POLICY_MESSAGE = {
  source: PARENT_MESSAGE_SOURCE,
  kind: 'external-link-policy',
  mode: 'parent',
} as const

export function createSandboxChallenge(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  )
}

export function ensureSandboxChallenge(challenge: string | null): string {
  return challenge ?? createSandboxChallenge()
}

export function acceptSandboxToken(
  registeredToken: string | null,
  registeredChallenge: string | null,
  challenge: unknown,
  token: unknown,
): string | null {
  return registeredToken === null &&
    registeredChallenge !== null &&
    typeof challenge === 'string' &&
    challenge.length > 0 &&
    typeof token === 'string' &&
    token.length > 0 &&
    challenge === registeredChallenge
    ? token
    : registeredToken
}

export function canUseOsHandler(
  registeredToken: string | null,
  token: unknown,
  isActive: boolean,
): boolean {
  return (
    registeredToken !== null &&
    registeredToken.length > 0 &&
    typeof token === 'string' &&
    token.length > 0 &&
    token === registeredToken &&
    isActive
  )
}

export const VIOLATION_REPORTER_TAG = `<script>${VIOLATION_REPORTER_SCRIPT_BODY}</script>`

export {
  isRect,
  parseSandboxMessage,
  parseTextLocus,
  type AnchorResolutionMessage,
  type CommentOutsidePointerDownMessage,
  type CommentThreadSelectedMessage,
  type CspViolationMessage,
  type ElementAnnotateMessage,
  type HashChangedMessage,
  type LinkClickedMessage,
  type MermaidRenderRequestMessage,
  type PdfPageChangedMessage,
  type Rect,
  type SandboxMessage,
  type TextLocus,
  type TextSelectionClearedMessage,
  type TextSelectionMessage,
} from './reporter-protocol.js'
