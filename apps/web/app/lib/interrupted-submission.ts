import {
  parseSubmission,
  report,
  type Submission,
} from '@conform-to/react/future'
import { data, isRouteErrorResponse } from 'react-router'
import type { TKey } from '~/i18n/messages'

export function isInterruptedRequest(error: unknown) {
  return isRouteErrorResponse(error)
    ? [502, 503, 504].includes(error.status)
    : error instanceof TypeError ||
        (error instanceof Error &&
          error.message === 'Unable to decode turbo-stream response' &&
          'cause' in error)
}

export async function settleInterrupted<T, Reply>(
  submit: () => Promise<T>,
  reply: () => Reply | undefined,
) {
  try {
    return await submit()
  } catch (error) {
    const answer = isInterruptedRequest(error) ? reply() : undefined
    if (answer === undefined) throw error
    return data(answer, { status: 409 })
  }
}

export async function interruptible<T, Reply>(
  {
    request,
    serverAction,
  }: { request: Request; serverAction: () => Promise<T> },
  reply: (submission: Submission, form: FormData) => Reply | undefined,
) {
  const form = await request.clone().formData()
  return settleInterrupted(serverAction, () =>
    reply(parseSubmission(form), form),
  )
}

export function interruptedReport(submission: Submission, key: TKey) {
  return report<TKey[]>(submission, { error: { formErrors: [key] } })
}

// Single Fetch reconstructs a development exception by name in the browser.
// Keep server TypeErrors distinguishable from a rejected browser fetch.
export async function runConfirmedMutation<T>(mutate: () => Promise<T> | T) {
  try {
    return await mutate()
  } catch (error) {
    if (error instanceof TypeError)
      throw new Error(error.message, { cause: error })
    throw error
  }
}
