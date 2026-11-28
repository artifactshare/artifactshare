// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('~/hooks/use-t', () => ({
  useT: () => ({ t: (key: string) => key, locale: 'en' }),
}))

import { RecipientPicker } from './recipient-picker'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('loads recipients once typing pauses, with the latest query', async () => {
  const queries: string[] = []
  const router = createMemoryRouter(
    [
      {
        path: '/settings',
        element: (
          <RecipientPicker
            excludeUserId="leaving"
            currentUser={{ id: 'me', name: 'Me', email: 'me@example.com' }}
            value="me"
            onChange={() => undefined}
            disabled={false}
            allowNone
          />
        ),
      },
      {
        path: '/settings/recipients',
        loader: ({ request }) => {
          const url = new URL(request.url)
          const query = url.searchParams.get('q') ?? ''
          queries.push(`${query}|${url.searchParams.get('exclude')}`)
          return {
            query,
            recipients: [
              { id: 'robin', name: 'Robin', email: 'robin@example.com' },
            ],
            total: 1,
          }
        },
      },
    ],
    { initialEntries: ['/settings'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const input = () => container.querySelector<HTMLInputElement>('input')!
  const type = (value: string) =>
    act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!
      setter.call(input(), value)
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })
  try {
    await act(async () => root.render(<RouterProvider router={router} />))
    await act(async () => vi.advanceTimersByTimeAsync(249))
    expect(queries).toEqual([])
    await act(async () => vi.advanceTimersByTimeAsync(1))
    await vi.waitFor(() => expect(queries).toEqual(['|leaving']))

    await type('r')
    await act(async () => vi.advanceTimersByTimeAsync(100))
    await type('ro')
    await act(async () => vi.advanceTimersByTimeAsync(100))
    await type('rob')
    await act(async () => vi.advanceTimersByTimeAsync(249))
    expect(queries).toEqual(['|leaving'])
    await act(async () => vi.advanceTimersByTimeAsync(1))
    await vi.waitFor(() => expect(queries).toEqual(['|leaving', 'rob|leaving']))
    await vi.waitFor(() => expect(container.textContent).toContain('Robin'))
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})
