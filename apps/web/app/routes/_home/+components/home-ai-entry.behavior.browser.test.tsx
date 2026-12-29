import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { setAnalyticsRuntimeState } from '~/lib/analytics/track.client'
import { waitForBrowserLayout } from '~/test/browser-layout'
import { HomeAiConnectButton } from './home-ai-entry'
import '~/app.css'

let root: Root | undefined
let container: HTMLDivElement | undefined

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
})

async function renderButton(waiting: boolean) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <TooltipProvider>
          <HomeAiConnectButton
            entry={{ kind: waiting ? 'waiting' : 'connect' }}
            firstRun={false}
            onStart={() => {}}
          />
        </TooltipProvider>
      </MemoryRouter>,
    ),
  )
  await waitForBrowserLayout()
}

test('opens both connection routes from the Home button and closes on Escape', async () => {
  await renderButton(false)
  const trigger = page.getByRole('button', { name: 'Connect your AI' })
  await trigger.click()

  const popover = page.getByRole('dialog', {
    name: 'Share straight from your AI',
  })
  await expect.element(popover).toBeVisible()
  await expect.element(popover).toHaveFocus()
  await expect
    .element(popover.getByRole('link', { name: 'Add to Claude' }))
    .toHaveAttribute('target', '_blank')
  await expect
    .element(popover.getByRole('link', { name: 'Steps for ChatGPT' }))
    .toHaveAttribute('href', '/connect#chatgpt')
  await expect
    .element(popover.getByText('npx --yes @artifactshare/cli init'))
    .toBeVisible()
  await expect
    .element(popover.getByRole('link', { name: 'Connect AI tools' }))
    .toHaveAttribute('href', '/connect')
  await expect
    .element(popover.getByText('Connection complete.', { exact: false }))
    .not.toBeInTheDocument()

  await userEvent.keyboard('{Escape}')
  await expect.element(popover).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()
})

test('closes on one Escape after focus reaches the command copy button', async () => {
  await renderButton(false)
  const trigger = page.getByRole('button', { name: 'Connect your AI' })
  await trigger.click()
  const popover = page.getByRole('dialog', {
    name: 'Share straight from your AI',
  })
  await expect.element(popover).toHaveFocus()
  await userEvent.tab()
  await userEvent.tab()
  await userEvent.tab()
  await expect
    .element(popover.getByRole('button', { name: 'Copy' }))
    .toHaveFocus()

  await userEvent.keyboard('{Escape}')
  await expect.element(popover).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()
})

test('leads with the waiting message once an AI is connected', async () => {
  await renderButton(true)
  await page.getByRole('button', { name: 'Connect your AI' }).click()

  await expect
    .element(
      page
        .getByRole('dialog', { name: 'Share straight from your AI' })
        .getByText('Connection complete.', { exact: false }),
    )
    .toBeVisible()
})

test('reports which AI route the user started from', async () => {
  const gtag = vi.fn()
  const preventNavigation = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('a'))
      event.preventDefault()
  }
  const analyticsWindow = window as Window & { gtag?: typeof gtag }
  analyticsWindow.gtag = gtag
  setAnalyticsRuntimeState({ shouldLoadAnalytics: true, measurementId: 'G-T' })
  document.addEventListener('click', preventNavigation, true)
  try {
    await renderButton(false)
    await page.getByRole('button', { name: 'Connect your AI' }).click()
    const popover = page.getByRole('dialog', {
      name: 'Share straight from your AI',
    })

    await popover.getByRole('link', { name: 'Add to Claude' }).click()
    await popover.getByRole('button', { name: 'Copy' }).click()

    expect(gtag.mock.calls).toEqual([
      ['event', 'ai_connect_started', { channel: 'mcp' }],
      ['event', 'ai_connect_started', { channel: 'cli' }],
    ])
  } finally {
    document.removeEventListener('click', preventNavigation, true)
    setAnalyticsRuntimeState({
      shouldLoadAnalytics: false,
      measurementId: null,
    })
    delete analyticsWindow.gtag
  }
})
