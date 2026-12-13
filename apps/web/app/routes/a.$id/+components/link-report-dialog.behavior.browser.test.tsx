import { useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import en from '~/i18n/en.json'
import { LinkReportDialog } from './link-report-dialog'
import '~/app.css'

const network = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{ url: string; body: Record<string, unknown> }>,
    respond: (): Promise<Response> =>
      Promise.resolve(Response.json({ ok: true })),
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') return Response.json({})
    state.calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')),
    })
    return state.respond()
  }) as typeof fetch
  return state
})

let root: Root | undefined
beforeEach(() => {
  network.calls = []
  network.respond = () => Promise.resolve(Response.json({ ok: true }))
})
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

function Harness() {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
        Report
      </button>
      <LinkReportDialog
        shareableId="link1"
        open={open}
        onOpenChange={setOpen}
        returnFocusTo={triggerRef}
      />
    </>
  )
}

function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <LocaleProvider locale="en">
      <Harness />
    </LocaleProvider>,
  )
}

const trigger = () => page.getByRole('button', { name: 'Report', exact: true })
const dialog = () =>
  page.getByRole('dialog', { name: en['vw.linkSafety.reportTitle'] })
const thanks = () =>
  page.getByRole('dialog', { name: en['vw.linkSafety.thanksTitle'] })
const reason = () =>
  dialog().getByRole('combobox', { name: en['vw.linkSafety.reason'] })
const note = () =>
  dialog().getByRole('textbox', { name: en['vw.linkSafety.note'] })
const submit = () => dialog().getByRole('button', { name: /^Submit/ })
const announcement = (text: string) =>
  page.getByRole('status').filter({ hasText: text })

async function openReport() {
  await trigger().click()
  await expect.element(dialog()).toBeInTheDocument()
}

async function chooseReason(name: string) {
  await reason().click()
  await page.getByRole('option', { name }).click()
  await expect.element(reason()).toHaveTextContent(name)
}

function describedText(element: Element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}

test('Submit without a reason asks for one under the reason, with no request', async () => {
  mount()
  await openReport()
  await expect.element(submit()).not.toHaveAttribute('aria-disabled')
  await submit().click()
  await expect
    .element(dialog().getByText(en['vw.linkSafety.reasonRequired']))
    .toBeInTheDocument()
  await expect.element(reason()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(reason()).toHaveFocus()
  expect(describedText(reason().element())).toBe(
    en['vw.linkSafety.reasonRequired'],
  )
  expect(network.calls).toHaveLength(0)
  await chooseReason(en['vw.linkSafety.reason.phishing'])
  await submit().click()
  await expect.element(thanks()).toBeInTheDocument()
  expect(network.calls).toEqual([
    { url: '/api/shareables/link1/report', body: { reason: 'phishing' } },
  ])
})

test('the note is labelled on its own, with guidance and a live count beside it', async () => {
  mount()
  await openReport()
  await expect.element(note()).toHaveAccessibleName(en['vw.linkSafety.note'])
  expect(describedText(note().element())).toBe(
    `${en['vw.linkSafety.noteGuidance']} 0 / 500`,
  )
  await note().fill('Asks for 📄 bank login')
  await expect
    .element(dialog().getByText('21 / 500', { exact: true }))
    .toBeInTheDocument()
})

test('a pasted note over the limit stays whole and is explained without a request', async () => {
  mount()
  await openReport()
  await chooseReason(en['vw.linkSafety.reason.malware'])
  const long = 'This page copies a bank login screen. '.repeat(16)
  await note().fill(long)
  await expect.element(note()).toHaveValue(long)
  await expect
    .element(dialog().getByText(`${long.trim().length} / 500`))
    .toBeInTheDocument()
  await submit().click()
  const tooLong = en['form.tooLong'].replace('{max}', '500')
  await expect.element(note()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(note()).toHaveFocus()
  expect(describedText(note().element())).toContain(tooLong)
  expect(network.calls).toHaveLength(0)
})

test('sending holds the dialog open, read-only, and sends one report', async () => {
  network.respond = () => new Promise(() => {})
  mount()
  await openReport()
  await chooseReason(en['vw.linkSafety.reason.phishing'])
  await note().fill('Fake sign-in page')
  await submit().click()
  await expect
    .element(dialog().getByRole('button', { name: /^Submitting…/ }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(note()).toHaveAttribute('readonly')
  await expect.element(submit()).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
  await expect
    .element(dialog().getByRole('button', { name: en['confirm.cancel'] }))
    .toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  dialog()
    .getByRole('button', { name: en['common.close'], exact: true })
    .element()
    .focus()
  await userEvent.keyboard('{Enter}')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  await reason().click({ force: true })
  await expect.element(page.getByRole('listbox')).not.toBeInTheDocument()
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  expect(network.calls).toEqual([
    {
      url: '/api/shareables/link1/report',
      body: { reason: 'phishing', note: 'Fake sign-in page' },
    },
  ])
})

test('after sending, one Close button takes focus and says what happens next', async () => {
  mount()
  await openReport()
  await chooseReason(en['vw.linkSafety.reason.impersonation'])
  await submit().click()
  await expect.element(thanks()).toBeInTheDocument()
  await expect
    .element(thanks())
    .toHaveAccessibleDescription(en['vw.linkSafety.thanksBody'])
  const buttons = thanks().getByRole('button').elements()
  expect(buttons.map((button) => button.textContent)).toEqual([
    en['vw.linkSafety.close'],
  ])
  await expect.element(thanks().getByRole('button')).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await expect.element(thanks()).not.toBeInTheDocument()
  await expect.element(trigger()).toHaveFocus()
  await trigger().click()
  await expect
    .element(reason())
    .toHaveTextContent(en['vw.linkSafety.reasonPlaceholder'])
})

test.each([
  [
    'offline',
    () => Promise.reject(new TypeError('Failed to fetch')),
    'form.offline',
  ],
  [
    '400',
    () =>
      Promise.resolve(
        Response.json({ error: 'invalid-report' }, { status: 400 }),
      ),
    'vw.linkSafety.reportInvalid',
  ],
  [
    '403',
    () =>
      Promise.resolve(Response.json({ error: 'forbidden' }, { status: 403 })),
    'vw.linkSafety.reportForbidden',
  ],
  [
    '404',
    () =>
      Promise.resolve(Response.json({ error: 'not-found' }, { status: 404 })),
    'vw.linkSafety.reportNotFound',
  ],
  [
    '500',
    () => Promise.resolve(new Response('', { status: 500 })),
    'vw.linkSafety.reportError',
  ],
] as const)(
  'a %s failure is explained in the dialog and focus stays on Submit',
  async (_name, respond, key) => {
    network.respond = respond
    mount()
    await openReport()
    await chooseReason(en['vw.linkSafety.reason.other'])
    await submit().click()
    await expect
      .element(dialog().getByText(en[key]).first())
      .toBeInTheDocument()
    await expect.element(submit()).toHaveFocus()
    expect(describedText(submit().element())).toBe(en[key])
    await expect.element(announcement(en[key])).toBeInTheDocument()
    await expect.element(dialog()).toBeInTheDocument()
  },
)

test('a retry clears the earlier problem while it is sent', async () => {
  network.respond = () => Promise.resolve(new Response('', { status: 500 }))
  mount()
  await openReport()
  await chooseReason(en['vw.linkSafety.reason.other'])
  await submit().click()
  await expect
    .element(dialog().getByText(en['vw.linkSafety.reportError']).first())
    .toBeInTheDocument()
  network.respond = () => new Promise(() => {})
  await submit().click()
  await expect
    .element(dialog().getByRole('button', { name: /^Submitting…/ }))
    .toBeInTheDocument()
  await expect
    .element(dialog().getByText(en['vw.linkSafety.reportError']))
    .not.toBeInTheDocument()
  expect(describedText(submit().element())).toBe('')
})

test('Cancel closes the dialog and returns focus to Report', async () => {
  mount()
  await openReport()
  await dialog().getByRole('button', { name: en['confirm.cancel'] }).click()
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(trigger()).toHaveFocus()
  expect(network.calls).toHaveLength(0)
})

test('the note is counted and checked without the spaces around it', async () => {
  mount()
  await openReport()
  await chooseReason(en['vw.linkSafety.reason.other'])
  const note500 = '📄'.repeat(500)
  await note().fill(`  ${note500}\n`)
  await expect
    .element(dialog().getByText('500 / 500', { exact: true }))
    .toBeInTheDocument()
  await submit().click()
  await expect.element(thanks()).toBeInTheDocument()
  expect(network.calls).toEqual([
    {
      url: '/api/shareables/link1/report',
      body: { reason: 'other', note: note500 },
    },
  ])
})

test('a report refused for coming too often says to wait', async () => {
  network.respond = () => Promise.resolve(new Response('', { status: 429 }))
  mount()
  await openReport()
  await chooseReason(en['vw.linkSafety.reason.other'])
  await submit().click()
  await expect.element(submit()).toHaveFocus()
  expect(describedText(submit().element())).toBe(
    en['vw.linkSafety.reportRateLimited'],
  )
})
