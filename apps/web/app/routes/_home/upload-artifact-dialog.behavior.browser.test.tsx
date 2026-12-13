import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import en from '~/i18n/en.json'
import { UploadArtifactDialog } from './+components/upload-artifact-dialog'
import '~/app.css'

type Responder = (signal: AbortSignal | undefined) => Promise<Response>

const network = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{ url: string; signal: AbortSignal | undefined }>,
    respond: (() => Promise.reject(new Error('unset'))) as (
      signal: AbortSignal | undefined,
    ) => Promise<Response>,
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') return Response.json({})
    const signal = init?.signal ?? undefined
    state.calls.push({ url: String(input), signal })
    return state.respond(signal)
  }) as typeof fetch
  return state
})

const uploaded = () =>
  Response.json({
    id: 'art1234567',
    versionId: 'ver1234567',
    artifactKind: 'html_page',
    shareUrl: 'https://artifactshare.test/a/art1234567',
  })

const hangUntilAborted: Responder = (signal) =>
  new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () =>
      reject(new DOMException('The operation was aborted.', 'AbortError')),
    )
  })

let root: Root | undefined
let router: ReturnType<typeof createMemoryRouter> | undefined
beforeEach(() => {
  network.calls = []
  network.respond = () => Promise.resolve(uploaded())
})
afterEach(() => {
  root?.unmount()
  router?.dispose()
  document.body.replaceChildren()
})

function Home() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Upload
      </button>
      <button type="button" onClick={() => setOpen(false)}>
        Close from parent
      </button>
      <UploadArtifactDialog
        open={open}
        onOpenChange={setOpen}
        defaultVisibility="workspace"
        workspaceHd="example.com"
        availableVisibilities={['private', 'workspace', 'link']}
        linkSharingAvailable={false}
        user={{
          id: 'u-owner',
          email: 'owner@example.com',
          name: 'Owner',
          image: null,
          initial: 'O',
        }}
      />
    </>
  )
}

async function mount() {
  router = createMemoryRouter(
    [
      { path: '/', element: <Home /> },
      { path: '/a/:id', element: <p>Opened artifact</p> },
    ],
    { initialEntries: ['/'] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const activeRouter = router
  await act(async () =>
    root?.render(
      <LocaleProvider locale="en">
        <RouterProvider router={activeRouter} />
      </LocaleProvider>,
    ),
  )
}

const opener = () => page.getByRole('button', { name: 'Upload', exact: true })
const dialog = () => page.getByRole('dialog')
const dropzone = () =>
  dialog().getByRole('button', { name: en['upload.drop.label'] })
const busyDropzone = (name: string) =>
  dialog().getByRole('button', { name: `Uploading ${name}…` })
const audience = () =>
  dialog().getByRole('button', { name: en['upload.visibility.label'] })
const cancel = () => dialog().getByRole('button', { name: en['upload.cancel'] })
const retry = () => dialog().getByRole('button', { name: en['upload.retry'] })
const status = (text: string) =>
  dialog().getByRole('status').filter({ hasText: text })
const lateReply = () => {
  const reply: { finish?: () => void; response?: Response } = {}
  network.respond = () =>
    new Promise((resolve) => {
      reply.finish = () => {
        reply.response = uploaded()
        resolve(reply.response)
      }
    })
  return reply
}

async function openDialog() {
  await opener().click()
  await expect.element(dropzone()).toBeVisible()
}

function fileInput() {
  const input = document.querySelector<HTMLInputElement>(
    'input[type="file"]:not([multiple])',
  )
  expect(input).not.toBeNull()
  return input!
}

function startingWith(text: string) {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
}

function html(name: string, body = '<p>hi</p>') {
  return new File([body], name, { type: 'text/html' })
}

function drop(target: Element, files: File[]) {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      files,
      items: files.map((file) => ({ getAsFile: () => file })),
    },
  })
  target.dispatchEvent(event)
}

test('audience comes before the dropzone, link sharing says why it is unavailable, and the limits describe the dropzone', async () => {
  await mount()
  await openDialog()
  const order = [audience().element(), dropzone().element()]
  expect(
    order[0]!.compareDocumentPosition(order[1]!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  await expect
    .element(dropzone())
    .toHaveAccessibleDescription(
      new RegExp(
        'Up to 25 MB\\. For a React SPA or static export, choose the built folder \\(up to 50 files, 10 MB each\\)\\.',
      ),
    )
  await audience().click()
  await expect
    .element(
      page
        .getByRole('menuitemradio')
        .filter({ hasText: en['upload.visibility.link.unavailable'] }),
    )
    .toHaveAttribute('aria-disabled', 'true')
})

test('an upload in flight locks the dialog and refuses a second upload from a drop or the picker', async () => {
  network.respond = hangUntilAborted
  await mount()
  await openDialog()
  await userEvent.upload(fileInput(), html('report.html'))
  await expect.element(busyDropzone('report.html')).toBeVisible()
  await expect
    .element(busyDropzone('report.html'))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(dialog()).toHaveAttribute('aria-busy', 'true')
  await expect.element(audience()).toHaveAttribute('aria-disabled', 'true')
  await expect.element(status('Uploading report.html…')).toBeInTheDocument()

  drop(busyDropzone('report.html').element(), [html('second.html')])
  await userEvent.upload(fileInput(), html('third.html'))
  await busyDropzone('report.html').click({ force: true })
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  expect(network.calls).toHaveLength(1)
})

test('Cancel aborts the request, stays on the page, and says so under the dropzone until the next action', async () => {
  network.respond = hangUntilAborted
  await mount()
  await openDialog()
  await userEvent.upload(fileInput(), html('report.html'))
  await cancel().click()
  expect(network.calls[0]?.signal?.aborted).toBe(true)
  await expect.element(dropzone()).not.toHaveAttribute('aria-disabled')
  await expect.element(dropzone()).toHaveFocus()
  await expect.element(status(en['upload.canceled'])).toBeInTheDocument()
  await expect
    .element(dropzone())
    .toHaveAccessibleDescription(startingWith(en['upload.canceled']))
  const notice = document.getElementById(
    dropzone().element().getAttribute('aria-describedby')!.split(' ')[0]!,
  )
  expect(notice?.textContent).toBe(en['upload.canceled'])
  expect(notice?.closest('.sr-only')).toBeNull()
  await expect.element(cancel()).not.toBeInTheDocument()
  await expect.element(dropzone()).not.toHaveAttribute('aria-invalid')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')

  network.respond = () => new Promise(() => {})
  await userEvent.upload(fileInput(), html('again.html'))
  await expect.element(busyDropzone('again.html')).toBeVisible()
  expect(document.getElementById(notice!.id)).toBeNull()
})

test('a reply that lands after Cancel does not open the file, and says the file was saved', async () => {
  const reply = lateReply()
  await mount()
  await openDialog()
  await userEvent.upload(fileInput(), html('report.html'))
  await cancel().click()
  expect(network.calls[0]?.signal?.aborted).toBe(true)
  expect(reply.finish).toBeDefined()
  reply.finish!()
  await expect
    .element(status(en['upload.savedBeforeCancel']))
    .toBeInTheDocument()
  await expect
    .element(dropzone())
    .toHaveAccessibleDescription(startingWith(en['upload.savedBeforeCancel']))
  await expect
    .element(dialog().getByRole('link', { name: en['upload.openFile'] }))
    .toHaveAttribute('href', '/a/art1234567')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  expect(router?.state.location.pathname).toBe('/')
  await expect
    .element(page.getByText('Opened artifact'))
    .not.toBeInTheDocument()
})

test('closing the dialog from its parent mid-upload aborts the request and opens nothing', async () => {
  const reply = lateReply()
  await mount()
  await openDialog()
  await userEvent.upload(fileInput(), html('report.html'))
  await expect.element(busyDropzone('report.html')).toBeVisible()
  const closeFromParent = page
    .getByRole('button', { name: 'Close from parent', includeHidden: true })
    .element() as HTMLButtonElement
  await act(async () => closeFromParent.click())
  await expect.element(dialog()).not.toBeInTheDocument()
  expect(network.calls[0]?.signal?.aborted).toBe(true)
  reply.finish!()
  await vi.waitFor(() => expect(reply.response?.bodyUsed).toBe(true))
  await expect.poll(() => router?.state.navigation.state).toBe('idle')
  expect(router?.state.location.pathname).toBe('/')
  await expect
    .element(page.getByText('Opened artifact'))
    .not.toBeInTheDocument()
})

test('a refused upload is explained under the dropzone, takes focus there, and offers Retry', async () => {
  network.respond = () =>
    Promise.resolve(
      Response.json(
        { error: { code: 'storage-failed', message: 'R2 down' } },
        { status: 500 },
      ),
    )
  await mount()
  await openDialog()
  await userEvent.upload(fileInput(), html('report.html'))
  await expect.element(dropzone()).toHaveFocus()
  await expect.element(dropzone()).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(dropzone())
    .toHaveAccessibleDescription(startingWith(en['upload.error.storageFailed']))
  network.respond = () => Promise.resolve(uploaded())
  await retry().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  expect(network.calls).toHaveLength(2)
})

test('a lost connection says so in words, never the browser error', async () => {
  network.respond = () => Promise.reject(new TypeError('Failed to fetch'))
  await mount()
  await openDialog()
  await userEvent.upload(fileInput(), html('report.html'))
  await expect
    .element(dialog().getByText(en['upload.error.offline']))
    .toBeVisible()
  await expect.element(dropzone()).toHaveFocus()
  await expect.element(retry()).toBeVisible()
  const folder = dialog().getByRole('button', {
    name: en['upload.pick.folder'],
  })
  expect(retry().element().parentElement).toBe(folder.element().parentElement)
  expect(document.body.textContent).not.toContain('Failed to fetch')
})

test('an unreadable success reply is not offered as a Retry, and an empty file is refused before sending', async () => {
  network.respond = () => Promise.resolve(Response.json({ ok: true }))
  await mount()
  await openDialog()
  await userEvent.upload(fileInput(), html('report.html'))
  await expect
    .element(dialog().getByText(en['upload.error.unconfirmed']))
    .toBeVisible()
  await expect.element(retry()).not.toBeInTheDocument()
  await expect
    .element(dialog().getByRole('link', { name: en['home.myFiles'] }))
    .toHaveAttribute('href', '/files')
  expect(router?.state.location.pathname).toBe('/')

  await userEvent.upload(fileInput(), html('empty.html', ''))
  await expect
    .element(dropzone())
    .toHaveAccessibleDescription(startingWith(en['upload.error.emptyFile']))
  await expect.element(status(en['upload.error.emptyFile'])).toBeInTheDocument()
  expect(network.calls).toHaveLength(1)
})

test('closing the dialog returns focus to the button that opened it', async () => {
  await mount()
  await openDialog()
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(opener()).toHaveFocus()
})
