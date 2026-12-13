import type { MiddlewareFunction } from 'react-router'
import {
  runConfirmedMutation,
  settleInterrupted,
} from '~/lib/interrupted-submission'

export function interruptedOutcome(intent: string) {
  return {
    ok: false as const,
    code: 'submission-interrupted' as const,
    intent,
  }
}

export function confirmationResult<T>(
  intent: string,
  submit: () => Promise<T>,
) {
  return settleInterrupted(submit, () => interruptedOutcome(intent))
}

export type ServerMiddleware<T> = (
  ...args: Parameters<MiddlewareFunction<Response>>
) => T | Promise<T>

export function settingsSubmissionMiddleware<T>(
  middleware: ServerMiddleware<T>,
): ServerMiddleware<T> {
  return (args, next) => {
    const { request, url } = args
    // Every spelling the router accepts for a Settings page, including a
    // trailing slash and its Single Fetch data URL.
    if (
      request.method !== 'POST' ||
      !/^\/settings(?:[/.]|$)/.test(url.pathname)
    )
      return middleware(args, next)
    return runConfirmedMutation<T>(() => middleware(args, next))
  }
}
