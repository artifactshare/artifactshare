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
    calls: [] as Array<{
      url: string
      signal: AbortSignal | undefined
      body: BodyInit | null | undefined
    }>,
    respond: (() => Promise.reject(new Error('unset'))) as (
      signal: AbortSignal | undefined,
    ) => Promise<Response>,
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') return Response.json({})
    const signal = init?.signal ?? undefined
    state.calls.push({ url: String(input), signal, body: init?.body })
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
const tab = (name: string) => dialog().getByRole('tab', { name, exact: true })
const markdown = () =>
  dialog().getByRole('textbox', { name: en['upload.paste.label'] })
const submit = () =>
  dialog().getByRole('button', { name: en['upload.paste.submit'], exact: true })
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

async function openPaste() {
  await openDialog()
  await tab(en['upload.source.paste']).click()
  await expect.element(markdown()).toBeVisible()
}

async function sentUpload(call: number) {
  const body = network.calls[call]?.body
  if (!(body instanceof FormData)) throw new Error('No form was sent')
  const file = body.get('file')
  if (!(file instanceof File)) throw new Error('No file was sent')
  return {
    name: file.name,
    type: file.type,
    text: await file.text(),
    visibility: body.get('visibility'),
  }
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

test('pasted Markdown is sent as a named .md file with the chosen audience, and opens', async () => {
  await mount()
  await openPaste()
  await audience().click()
  await page
    .getByRole('menuitemradio')
    .filter({ hasText: en['upload.visibility.private'] })
    .click()
  const text = '# Plan / Q3\n\n- first\n- second\n'
  await markdown().fill(text)
  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  expect(router?.state.location.pathname).toBe('/a/art1234567')
  expect(network.calls).toHaveLength(1)
  expect(network.calls[0]?.url).toBe('/api/shareables/uploads')
  expect(await sentUpload(0)).toEqual({
    name: 'Plan Q3.md',
    type: 'text/markdown',
    text,
    visibility: 'private',
  })
})

test('Control+Enter in the Markdown field uploads, and Enter alone does not', async () => {
  await mount()
  await openPaste()
  await markdown().fill('# Shortcut')
  await userEvent.keyboard('{Enter}')
  expect(network.calls).toHaveLength(0)
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  expect(network.calls).toHaveLength(1)
})

test('blank Markdown is refused on the field, and typing or switching tabs clears the refusal', async () => {
  await mount()
  await openPaste()
  await markdown().fill(' \n ')
  await submit().click()
  await expect.element(markdown()).toHaveFocus()
  await expect.element(markdown()).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(markdown())
    .toHaveAccessibleDescription(startingWith(en['upload.error.emptyPaste']))
  expect(network.calls).toHaveLength(0)

  await userEvent.keyboard('a')
  await expect.element(markdown()).not.toHaveAttribute('aria-invalid')
  await expect
    .element(dialog().getByText(en['upload.error.emptyPaste']))
    .not.toBeInTheDocument()

  await markdown().fill('')
  await submit().click()
  await expect.element(markdown()).toHaveAttribute('aria-invalid', 'true')
  await tab(en['upload.source.file']).click()
  await expect.element(dropzone()).not.toHaveAttribute('aria-invalid')
  await expect
    .element(dialog().getByText(en['upload.error.emptyPaste']))
    .not.toBeInTheDocument()
})

test('a refused paste keeps the text, and the submit button sends what is there now', async () => {
  network.respond = () =>
    Promise.resolve(
      Response.json(
        { error: { code: 'storage-failed', message: 'R2 down' } },
        { status: 500 },
      ),
    )
  await mount()
  await openPaste()
  await markdown().fill('# Draft')
  await submit().click()
  await expect.element(markdown()).toHaveFocus()
  await expect
    .element(markdown())
    .toHaveAccessibleDescription(startingWith(en['upload.error.storageFailed']))
  await expect.element(markdown()).toHaveValue('# Draft')
  await expect.element(retry()).not.toBeInTheDocument()

  network.respond = () => Promise.resolve(uploaded())
  await markdown().fill('# Final')
  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  expect(await sentUpload(1)).toMatchObject({
    name: 'Final.md',
    text: '# Final',
  })
})

test('closing and reopening the dialog keeps the pasted text and its tab', async () => {
  await mount()
  await openPaste()
  await markdown().fill('# Unsent')
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await opener().click()
  await expect
    .element(tab(en['upload.source.paste']))
    .toHaveAttribute('aria-selected', 'true')
  await expect.element(markdown()).toHaveValue('# Unsent')
})

test('a paste in flight locks the field and the tabs, and Cancel returns to the text', async () => {
  network.respond = hangUntilAborted
  await mount()
  await openPaste()
  await markdown().fill('# Slow')
  await submit().click()
  await expect.element(cancel()).toBeVisible()
  await expect.element(markdown()).toHaveAttribute('readonly')
  await expect
    .element(dialog().getByRole('button', { name: 'Uploading…' }))
    .toHaveAttribute('aria-disabled', 'true')
  const fileTab = tab(en['upload.source.file'])
  await expect.element(fileTab).toHaveAttribute('aria-disabled', 'true')
  await fileTab.click({ force: true })
  ;(fileTab.element() as HTMLElement).focus()
  await userEvent.keyboard('{Enter}')
  await expect
    .element(tab(en['upload.source.paste']))
    .toHaveAttribute('aria-selected', 'true')
  expect(network.calls).toHaveLength(1)

  await cancel().click()
  await expect.element(markdown()).toHaveFocus()
  await expect.element(markdown()).not.toHaveAttribute('readonly')
  await expect.element(markdown()).toHaveValue('# Slow')
  await expect
    .element(markdown())
    .toHaveAccessibleDescription(startingWith(en['upload.canceled']))
  await expect.element(fileTab).not.toHaveAttribute('aria-disabled')
})

test('on a phone the paste controls are 44px tall and long text scrolls inside the field', async () => {
  await page.viewport(375, 667)
  await mount()
  await openPaste()
  await markdown().fill('# Long\n'.repeat(400))
  for (const control of [
    tab(en['upload.source.file']),
    tab(en['upload.source.paste']),
    submit(),
  ])
    expect(
      control.element().getBoundingClientRect().height,
    ).toBeGreaterThanOrEqual(44)
  const field = markdown().element()
  expect(field.scrollHeight).toBeGreaterThan(field.clientHeight)
  expect(dialog().element().getBoundingClientRect().height).toBeLessThanOrEqual(
    667,
  )
  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
})
