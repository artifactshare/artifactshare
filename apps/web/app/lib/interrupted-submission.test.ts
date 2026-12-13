import {
  redirect,
  type UNSAFE_DataWithResponseInit as DataWithResponseInit,
} from 'react-router'
import { expect, test } from 'vitest'
import {
  interruptedReport,
  interruptible,
  isInterruptedRequest,
  runConfirmedMutation,
} from './interrupted-submission'

// What the router hands a confirmation when a response arrived with an error
// status: the shape `isRouteErrorResponse` recognizes.
const routeError = (status: number) => ({
  status,
  statusText: '',
  internal: false,
  data: null,
})

// A request the app never answered can be retried. The app's own answer, at
// any status, is a result the confirmation must show instead.
test.each([
  [502, true],
  [503, true],
  [504, true],
  [500, false],
  [401, false],
  [403, false],
  [404, false],
  [409, false],
])('a %i response counts as an interrupted request: %s', (status, expected) => {
  expect(isInterruptedRequest(routeError(status))).toBe(expected)
})

test('a lost connection and an unreadable response are interrupted', () => {
  expect(isInterruptedRequest(new TypeError('Failed to fetch'))).toBe(true)
  expect(
    isInterruptedRequest(
      new Error('Unable to decode turbo-stream response', {
        cause: new TypeError('network error'),
      }),
    ),
  ).toBe(true)
})

test('a server failure and a decode message without a cause are not', () => {
  expect(
    isInterruptedRequest(new Error('Unable to decode turbo-stream response')),
  ).toBe(false)
  expect(isInterruptedRequest(new Error('service fault'))).toBe(false)
  expect(isInterruptedRequest(null)).toBe(false)
})

function submission(fields: Record<string, string>) {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.set(name, value)
  return new Request('https://app.test/projects', { method: 'POST', body })
}

const keepDraft = (
  submitted: Parameters<typeof interruptedReport>[0],
  form: FormData,
) => ({
  intent: form.get('intent'),
  result: interruptedReport(submitted, 'settings.createInterrupted'),
})

test('a lost connection answers 409 with the typed values and a form-level message', async () => {
  const request = submission({ intent: 'create-project', name: 'Roadmap' })
  let read: FormData | undefined
  const answer = await interruptible(
    {
      request,
      serverAction: async () => {
        read = await request.formData()
        throw new TypeError('Failed to fetch')
      },
    },
    keepDraft,
  )
  expect(read?.get('name')).toBe('Roadmap')
  const { data, init } = answer as DataWithResponseInit<
    ReturnType<typeof keepDraft>
  >
  expect(init?.status).toBe(409)
  expect(data.intent).toBe('create-project')
  expect(data.result.error).toEqual({
    formErrors: ['settings.createInterrupted'],
    fieldErrors: {},
  })
  expect(data.result.submission.payload).toMatchObject({ name: 'Roadmap' })
  expect(data.result.targetValue).toBeUndefined()
})

test('an answer from the app passes through untouched', async () => {
  const saved = { ok: true }
  await expect(
    interruptible(
      {
        request: submission({ intent: 'create-project' }),
        serverAction: async () => saved,
      },
      keepDraft,
    ),
  ).resolves.toBe(saved)
})

test('a server TypeError reaches the error boundary instead of reading as offline', async () => {
  const fault = new TypeError('cannot read properties of undefined')
  const thrown = await interruptible(
    {
      request: submission({ intent: 'create-project' }),
      serverAction: () => runConfirmedMutation(() => Promise.reject(fault)),
    },
    keepDraft,
  ).catch((error: unknown) => error)
  expect(thrown).not.toBeInstanceOf(TypeError)
  expect(thrown).toMatchObject({ message: fault.message, cause: fault })
  expect(isInterruptedRequest(thrown)).toBe(false)
})

test('a redirect the app throws passes through untouched', async () => {
  const moved = redirect('/sign-in', 303)
  const thrown = await interruptible(
    {
      request: submission({ intent: 'create-project', name: 'Roadmap' }),
      serverAction: () => Promise.reject(moved),
    },
    keepDraft,
  ).catch((error: unknown) => error)
  expect(thrown).toBe(moved)
  expect(isInterruptedRequest(moved)).toBe(false)
})

test('a failure the form does not handle is thrown as it came', async () => {
  const lost = new TypeError('Failed to fetch')
  await expect(
    interruptible(
      {
        request: submission({ intent: 'pin' }),
        serverAction: () => Promise.reject(lost),
      },
      () => undefined,
    ),
  ).rejects.toBe(lost)
})
