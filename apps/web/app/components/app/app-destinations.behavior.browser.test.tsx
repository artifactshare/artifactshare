import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createRoutesStub, useLoaderData } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import '~/app.css'
import { AppDestinations } from '~/components/app/app-destinations'
import { LocaleProvider } from '~/hooks/use-t'
import en from '~/i18n/en.json'
import type { PublisherDestination } from '~/modules/organize'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root | undefined
let container: HTMLDivElement | undefined
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  container?.remove()
  vi.restoreAllMocks()
})

const candidate = {
  id: 'weekly',
  name: 'Weekly',
  baseVisibility: 'private' as const,
  updatedAt: '2026-12-01T00:00:00Z',
  effects: { hasGuests: true, slackChannel: 'weekly' },
}

async function render(answer: { ok: boolean }) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      projects: [candidate],
      preferredProject: null,
      nextCursor: null,
    }),
  )
  const sent: Record<string, unknown>[] = []
  let destinations: PublisherDestination[] = []
  const Stub = createRoutesStub([
    {
      path: '/',
      loader: () => ({ destinations }),
      action: async ({ request }) => {
        const change = Object.fromEntries(await request.formData())
        sent.push(change)
        if (answer.ok)
          destinations =
            change.intent === 'allow'
              ? [
                  {
                    projectId: 'weekly',
                    name: 'Weekly',
                    baseVisibility: 'private',
                    canPost: true,
                    ...candidate.effects,
                  },
                ]
              : []
        return { intent: change.intent, ok: answer.ok }
      },
      Component: () => (
        <AppDestinations
          account={{ email: 'dana@example.com', workspace: null }}
          appName="Recorder"
          destinations={
            useLoaderData<{ destinations: PublisherDestination[] }>()
              .destinations
          }
        />
      ),
    },
  ])
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <LocaleProvider locale="en">
        <Stub />
      </LocaleProvider>,
    ),
  )
  return sent
}

const add = () =>
  page.getByRole('button', { name: en['destinations.allow'], exact: true })

test('shows what sharing does before the project is added, then removes it', async () => {
  const sent = await render({ ok: true })
  await expect.element(page.getByText(en['destinations.none'])).toBeVisible()
  expect(add().query()).toBeNull()

  await page.getByRole('button', { name: /^Weekly/u }).click()
  await expect.element(page.getByText(en['destinations.guests'])).toBeVisible()
  await expect
    .element(page.getByText('Sharing posts to #weekly in Slack'))
    .toBeVisible()
  await add().click()

  await expect
    .element(page.getByText('Added “Weekly”. Go back to the app to share.'))
    .toBeVisible()
  await page.getByRole('button', { name: 'Remove “Weekly”' }).click()
  await expect.element(page.getByText('Removed “Weekly”.')).toBeVisible()
  await expect.element(page.getByText(en['destinations.none'])).toBeVisible()
  expect(sent).toEqual([
    { intent: 'allow', projectId: 'weekly' },
    { intent: 'remove', projectId: 'weekly' },
  ])
})

test('says when the project could not be added', async () => {
  await render({ ok: false })
  await page.getByRole('button', { name: /^Weekly/u }).click()
  await add().click()
  await expect
    .element(page.getByText(en['destinations.failed.allow']))
    .toBeVisible()
  await expect.element(add()).toBeVisible()
})
