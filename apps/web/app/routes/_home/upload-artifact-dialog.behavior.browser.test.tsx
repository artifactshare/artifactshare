import { act, useState, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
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

type DialogProps = ComponentProps<typeof UploadArtifactDialog>

function Home(props: Partial<DialogProps>) {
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
        availableVisibilities={['private', 'workspace', 'link']}
        linkSharingAvailable={false}
        user={{
          id: 'u-owner',
          email: 'owner@example.com',
          name: 'Owner',
          image: null,
          initial: 'O',
        }}
        {...props}
      />
    </>
  )
}

async function mount(props: Partial<DialogProps> = {}) {
  router = createMemoryRouter(
    [
      { path: '/', element: <Home {...props} /> },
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
        <TooltipProvider>
          <RouterProvider router={activeRouter} />
        </TooltipProvider>
      </LocaleProvider>,
    ),
  )
}

const opener = () => page.getByRole('button', { name: 'Upload', exact: true })
const dialog = () => page.getByRole('dialog')
const audience = () =>
  dialog().getByRole('button', {
    name: startingWith(en['upload.visibility.label']),
  })
const audienceOption = (name: string) =>
  page.getByRole('radio', { name: startingWith(name) })
const cancel = () =>
  dialog().getByRole('button', { name: en['upload.dialog.stop'], exact: true })
const remove = () =>
  dialog().getByRole('button', { name: en['upload.dialog.clear'], exact: true })
const status = (text: string) =>
  dialog().getByRole('status').filter({ hasText: text })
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
  await expect.element(markdown()).toBeVisible()
}

async function pick(file: File) {
  await userEvent.upload(fileInput(), file)
  await expect
    .element(dialog().getByText(file.name, { exact: true }).first())
    .toBeVisible()
}

async function uploadFile(file: File) {
  await pick(file)
  await submit().click()
}

function paste(data: Record<string, string>, files: File[] = []) {
  const transfer = new DataTransfer()
  for (const [type, value] of Object.entries(data))
    transfer.setData(type, value)
  for (const file of files) transfer.items.add(file)
  const field = markdown().element() as HTMLElement
  field.focus()
  return field.dispatchEvent(
    new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: transfer,
    }),
  )
}

async function write(text: string) {
  await markdown().click()
  await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}{Backspace}')
  paste({ 'text/plain': text })
}

const dialogHeight = () => (dialog().element() as HTMLElement).offsetHeight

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
    'input[type="file"][accept*="image/png"]',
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

function picture(name: string) {
  const png = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    ),
    (char) => char.charCodeAt(0),
  )
  return new File([png], name, { type: 'image/png' })
}

function translated(key: keyof typeof en, values: Record<string, unknown>) {
  return en[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name]))
}

const imageDescription = (name: string) =>
  dialog().getByRole('textbox', {
    name: translated('upload.image.describe', { name }),
    exact: true,
  })
const heading = (name: string) =>
  markdown().getByRole('heading', { name, exact: true })
const pickBlock = (name: string) =>
  page.getByRole('option', { name: startingWith(name) })

async function sentText() {
  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  return (await sentUpload(0)).text
}

function drop(target: Element, files: File[]) {
  const transfer = new DataTransfer()
  for (const file of files) transfer.items.add(file)
  target.dispatchEvent(
    new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    }),
  )
}

const refuseStorage: Responder = () =>
  Promise.resolve(
    Response.json(
      { error: { code: 'storage-failed', message: 'R2 down' } },
      { status: 500 },
    ),
  )

test('a chosen file waits for the Upload button, can be removed, and gives the pasted text back', async () => {
  await mount()
  await openDialog()
  await write('# Kept')
  await pick(html('report.html'))
  await expect.element(markdown()).not.toBeInTheDocument()
  await expect.element(submit()).toHaveFocus()
  await expect.element(submit()).toHaveAccessibleDescription('report.html')
  expect(network.calls).toHaveLength(0)

  await remove().click()
  await expect.element(markdown()).toHaveFocus()
  await expect.element(heading('Kept')).toBeVisible()

  await uploadFile(html('report.html'))
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  expect(await sentUpload(0)).toMatchObject({
    name: 'report.html',
    visibility: 'workspace',
  })
})

test('a file dropped anywhere in the dialog is chosen', async () => {
  await mount()
  await openDialog()
  drop(dialog().getByRole('heading').element(), [html('dropped.html')])
  await expect.element(dialog().getByText('dropped.html')).toBeVisible()
  await expect.element(submit()).toHaveFocus()
  expect(network.calls).toHaveLength(0)
})

test('the dialog keeps its height through every state', async () => {
  await page.viewport(1280, 800)
  await mount()
  await openDialog()
  const height = dialogHeight()
  await submit().click()
  await expect
    .element(dialog().getByText(en['upload.error.nothingToUpload']).first())
    .toBeVisible()
  expect(dialogHeight()).toBe(height)
  await write('# Long\n'.repeat(400))
  expect(dialogHeight()).toBe(height)
  await pick(html(`${'long-name-'.repeat(30)}.html`))
  expect(dialogHeight()).toBe(height)
  network.respond = hangUntilAborted
  await submit().click()
  await expect.element(cancel()).toBeVisible()
  expect(dialogHeight()).toBe(height)
})

test('link sharing says why it is unavailable', async () => {
  await mount()
  await openDialog()
  await audience().click()
  await expect
    .element(page.getByText(en['upload.visibility.link.unavailable']))
    .toBeVisible()
  await expect
    .element(audienceOption(en['upload.visibility.link']))
    .toBeDisabled()
})

test('people added to a private file are counted on the button and sent, including an address left in the field', async () => {
  await mount({ defaultVisibility: 'private' })
  await openDialog()
  await write('# Private')
  await expect
    .element(audience())
    .toHaveAccessibleName(
      startingWith(`Who can view: ${en['upload.audience.onlyMe']}`),
    )
  await audience().click()
  const people = page.getByRole('combobox')
  await people.fill('first@example.com')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(page.getByText('first@example.com', { exact: true }))
    .toBeVisible()
  await people.fill('second@example.com')
  await audience().click({ force: true })
  await expect
    .element(audience())
    .toHaveAccessibleName('Who can view: Me and 2 more')
  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  const body = network.calls[0]?.body as FormData
  expect(JSON.stringify(Array.from(body.entries()))).toContain(
    'second@example.com',
  )
})

const projectProps = (
  baseVisibility: 'workspace' | 'private',
): Partial<DialogProps> => ({
  defaultVisibility: 'project',
  availableVisibilities: ['private', 'project'],
  destination: {
    containerId: 'c-1',
    label: 'Launch',
    baseVisibility,
    shareDefaults: [
      {
        id: 'bot-1',
        email: 'digest-bot@example.com',
        isExternal: false,
        user: { name: 'Nightly digest', kind: 'bot' },
      },
      {
        id: 'p-1',
        email: 'guest@other.example',
        isExternal: true,
        user: { name: null, kind: 'human' },
      },
    ],
  },
})

test('a project open to the workspace is never described as members only', async () => {
  await mount(projectProps('workspace'))
  await openDialog()
  await expect.element(dialog()).toHaveAccessibleName('Add to Launch')
  await expect
    .element(audience())
    .toHaveAccessibleName(`Who can view: ${en['upload.visibility.workspace']}`)
})

test('a members-only project lists its people and bots, and counts one outsider in the singular', async () => {
  await mount(projectProps('private'))
  await openDialog()
  await expect
    .element(audience())
    .toHaveAccessibleName(`Who can view: ${en['upload.audience.project']}`)
  await audience().click()
  await expect.element(page.getByText('1 person · 1 bot')).toBeVisible()
  await expect.element(page.getByText('Nightly digest')).toBeVisible()
  await expect.element(page.getByText('guest@other.example')).toBeVisible()
  await expect
    .element(page.getByText(/^1 person is outside your company\./))
    .toBeVisible()
  await expect
    .element(page.getByText('digest-bot@example.com'))
    .not.toBeInTheDocument()
})

test('an upload in flight locks the dialog and refuses a second upload', async () => {
  network.respond = hangUntilAborted
  await mount()
  await openDialog()
  await uploadFile(html('report.html'))
  await expect.element(cancel()).toBeVisible()
  await expect.element(dialog()).toHaveAttribute('aria-busy', 'true')
  await expect.element(audience()).toBeDisabled()
  await expect.element(remove()).toHaveAttribute('aria-disabled', 'true')
  await expect.element(status('Uploading report.html…')).toBeInTheDocument()

  drop(dialog().element(), [html('second.html')])
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  await expect
    .element(dialog().getByText('second.html'))
    .not.toBeInTheDocument()
  expect(network.calls).toHaveLength(1)
})

test('Cancel aborts the request, keeps the file, and says so until the next action', async () => {
  network.respond = hangUntilAborted
  await mount()
  await openDialog()
  await uploadFile(html('report.html'))
  await cancel().click()
  expect(network.calls[0]?.signal?.aborted).toBe(true)
  await expect.element(submit()).toHaveFocus()
  await expect.element(status(en['upload.canceled'])).toBeInTheDocument()
  await expect
    .element(submit())
    .toHaveAccessibleDescription(startingWith(en['upload.canceled']))
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')

  await pick(html('again.html'))
  await expect.element(status('again.html')).toBeInTheDocument()
  await expect.element(remove()).toHaveAccessibleDescription('again.html')
})

test('a reply that lands after Cancel does not open the file, and says the file was saved', async () => {
  const reply = lateReply()
  await mount()
  await openDialog()
  await uploadFile(html('report.html'))
  await cancel().click()
  reply.finish!()
  await expect
    .element(status(en['upload.savedBeforeCancel']))
    .toBeInTheDocument()
  await expect
    .element(dialog().getByRole('link', { name: en['upload.openFile'] }))
    .toHaveAttribute('href', '/a/art1234567')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  expect(router?.state.location.pathname).toBe('/')
})

test('closing the dialog from its parent mid-upload aborts the request and opens nothing', async () => {
  const reply = lateReply()
  await mount()
  await openDialog()
  await uploadFile(html('report.html'))
  await expect.element(cancel()).toBeVisible()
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
})

test('a refused upload keeps the file, explains itself, and the Upload button sends it again', async () => {
  network.respond = refuseStorage
  await mount()
  await openDialog()
  await uploadFile(html('report.html'))
  await expect.element(submit()).toHaveFocus()
  await expect
    .element(submit())
    .toHaveAccessibleDescription(startingWith(en['upload.error.storageFailed']))
  network.respond = () => Promise.resolve(uploaded())
  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  expect(network.calls).toHaveLength(2)
})

test('a lost connection says so in words, never the browser error', async () => {
  network.respond = () => Promise.reject(new TypeError('Failed to fetch'))
  await mount()
  await openDialog()
  await uploadFile(html('report.html'))
  await expect
    .element(dialog().getByText(en['upload.error.offline']).first())
    .toBeVisible()
  expect(document.body.textContent).not.toContain('Failed to fetch')
})

test('a signed-out reply keeps the text and opens sign-in in another tab', async () => {
  network.respond = () =>
    Promise.resolve(
      Response.json(
        { error: { code: 'unauthenticated', message: 'Sign in' } },
        { status: 401 },
      ),
    )
  await mount()
  await openDialog()
  await write('# Kept')
  await submit().click()
  await expect
    .element(
      dialog().getByRole('link', { name: startingWith(en['reauth.cta']) }),
    )
    .toHaveAttribute('target', '_blank')
  await expect.element(heading('Kept')).toBeVisible()
})

test('an unreadable success reply points at My files, and an empty file is refused before sending', async () => {
  network.respond = () => Promise.resolve(Response.json({ ok: true }))
  await mount()
  await openDialog()
  await uploadFile(html('report.html'))
  await expect
    .element(dialog().getByRole('link', { name: en['home.myFiles'] }))
    .toHaveAttribute('href', '/files')
  await remove().click()
  await userEvent.upload(fileInput(), html('empty.html', ''))
  await expect
    .element(markdown())
    .toHaveAccessibleDescription(startingWith(en['upload.error.emptyFile']))
  expect(network.calls).toHaveLength(1)
})

test('closing the dialog returns focus to the button that opened it, and reopening keeps the text', async () => {
  await mount()
  await openDialog()
  await write('# Unsent')
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(opener()).toHaveFocus()
  await openDialog()
  await expect.element(heading('Unsent')).toBeVisible()
})

test('pasted Markdown is sent as a named .md file with the chosen audience, and opens', async () => {
  await mount()
  await openDialog()
  await audience().click()
  await audienceOption(en['upload.audience.private']).click()
  await userEvent.keyboard('{Escape}')
  const text = '# Plan / Q3\n\n- first\n- second\n'
  await write(text)
  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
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
  await openDialog()
  await write('# Shortcut')
  await userEvent.keyboard('{Enter}')
  expect(network.calls).toHaveLength(0)
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  expect(network.calls).toHaveLength(1)
})

test('nothing to upload is refused on the field, and typing clears the refusal', async () => {
  await mount()
  await openDialog()
  await write(' \n ')
  await submit().click()
  await expect.element(markdown()).toHaveFocus()
  await expect.element(markdown()).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(markdown())
    .toHaveAccessibleDescription(
      startingWith(en['upload.error.nothingToUpload']),
    )
  expect(network.calls).toHaveLength(0)
  await userEvent.keyboard('a')
  await expect.element(markdown()).not.toHaveAttribute('aria-invalid')
})

test('formatted text is pasted as blocks after the caret, and one undo takes it back', async () => {
  await mount()
  await openDialog()
  await write('Before')
  paste({
    'text/plain': 'Plan\nfirst',
    'text/html': '<h2>Plan</h2><ul><li>first</li></ul>',
  })
  await expect.element(heading('Plan')).toBeVisible()
  await userEvent.keyboard('{ControlOrMeta>}z{/ControlOrMeta}')
  await expect.element(heading('Plan')).not.toBeInTheDocument()
  await userEvent.keyboard('{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}')
  expect(await sentText()).toBe('Before\n\n## Plan\n\n- first\n')
})

test('a table copied with a picture of itself is pasted as a table', async () => {
  await mount()
  await openDialog()
  paste(
    {
      'text/plain': 'A\tB',
      'text/html': '<table><tr><td>A</td><td>B</td></tr></table>',
    },
    [new File(['x'], 'image.png', { type: 'image/png' })],
  )
  await expect.element(markdown().getByRole('table')).toBeVisible()
  expect(await sentText()).toBe('| A | B |\n| --- | --- |')
})

test('typed Markdown and the block menu both make blocks', async () => {
  await mount()
  await openDialog()
  await markdown().click()
  await userEvent.keyboard('## Plan{Enter}/bul')
  await expect
    .element(pickBlock(en['editor.kind.bullet']))
    .toHaveAttribute('aria-selected', 'true')
  await userEvent.keyboard(
    '{Enter}first{Enter}second{Tab}{Enter}{Enter}{Enter}',
  )
  await userEvent.keyboard('Ask **now**, a/b')
  await expect.element(heading('Plan')).toBeVisible()
  expect(network.calls).toHaveLength(0)
  expect(await sentText()).toBe(
    '## Plan\n\n- first\n  - second\n\nAsk **now**, a/b\n',
  )
})

test('a table is edited from the clicked cell, and Escape or Tab returns to the text', async () => {
  await mount()
  await openDialog()
  await write('| Region | Sales |\n| --- | --- |\n| East | 12 |\n\nAfter')
  const source = () =>
    markdown().getByRole('textbox', { name: en['editor.editMarkdown'] })
  await markdown().getByRole('cell', { name: '12' }).click()
  await expect.element(source()).toHaveFocus()
  await userEvent.keyboard('0')
  await userEvent.keyboard('{Escape}')
  await expect.element(markdown()).toHaveFocus()
  await userEvent.keyboard('x{Backspace}')
  await expect
    .element(markdown().getByRole('cell', { name: '120' }))
    .toBeVisible()
  await markdown().getByRole('cell', { name: '120' }).click()
  await expect.element(source()).toHaveFocus()
  await userEvent.keyboard('{Tab}Next, ')
  expect(await sentText()).toBe(
    '| Region | Sales |\n| --- | --- |\n| East | 120 |\n\nNext, After',
  )
})

test('the menu names its choice, and canceling the + button leaves nothing behind', async () => {
  await mount()
  await openDialog()
  await write('# Plan')
  await dialog().getByRole('button', { name: en['editor.addBlock'] }).click()
  await expect.element(pickBlock(en['editor.kind.text'])).toBeVisible()
  await userEvent.keyboard('{ArrowDown}')
  const active = markdown().element().getAttribute('aria-activedescendant')
  expect(document.getElementById(active!)?.textContent).toContain(
    en['editor.kind.heading1'],
  )
  await userEvent.keyboard('{Escape}')
  await expect
    .element(pickBlock(en['editor.kind.text']))
    .not.toBeInTheDocument()
  await expect.element(markdown()).not.toHaveTextContent('/')
  const add = dialog().getByRole('button', { name: en['editor.addBlock'] })
  await add.click()
  await add.click()
  await markdown().getByRole('heading', { name: 'Plan' }).click()
  await expect.element(markdown()).not.toHaveTextContent('/')
  await expect.element(dialog()).toBeVisible()
})

test('a link is added from the keyboard, and leaving its field keeps it', async () => {
  await mount()
  await openDialog()
  await write('Plan')
  await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}')
  await userEvent.keyboard('{ControlOrMeta>}k{/ControlOrMeta}')
  const address = page.getByRole('textbox', {
    name: en['editor.linkAddress'],
  })
  await expect.element(address).toHaveFocus()
  await address.fill('not a url')
  await userEvent.keyboard('{Enter}')
  await expect.element(page.getByText(en['editor.linkInvalid'])).toBeVisible()
  await address.fill('example.com')
  await dialog().getByText(en['upload.dialog.title']).click()
  await expect
    .element(markdown().getByRole('link', { name: 'Plan' }))
    .toHaveAttribute('href', 'https://example.com')
})

test('nothing in the text can change while it is being sent', async () => {
  network.respond = hangUntilAborted
  await mount()
  await openDialog()
  await write('```js\n1\n```')
  await submit().click()
  await expect.element(markdown()).toHaveAttribute('contenteditable', 'false')
  await expect
    .element(markdown().getByRole('textbox'))
    .toHaveAttribute('readonly')
  await cancel().click()
  await expect.element(markdown()).toHaveAttribute('contenteditable', 'true')
  await expect.element(markdown()).toHaveFocus()
})

test('a pasted picture shows in the text, is described in place, and is sent with it', async () => {
  await mount()
  await openDialog()
  await write('# Plan')
  const height = dialogHeight()
  paste({}, [picture('image.png')])
  await expect
    .element(status(translated('upload.image.added', { n: 1 })))
    .toBeInTheDocument()
  await expect.element(imageDescription('image.png')).toBeVisible()
  paste({ 'text/html': '<a href="https://example.com"><img></a>' }, [
    picture('image.png'),
  ])
  await expect.element(imageDescription('image-2.png')).toBeVisible()
  expect(dialogHeight()).toBe(height)

  await imageDescription('image.png').fill('Sales [2026]')
  await imageDescription('image.png').click()
  await userEvent.keyboard('{Enter}')
  await expect.element(markdown()).toHaveFocus()
  await userEvent.keyboard('{Backspace}{Delete}{Delete}')

  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeVisible()
  const form = network.calls[0]?.body as FormData
  const sent = form.getAll('image') as File[]
  const { name, text } = await sentUpload(0)
  expect(name).toBe('Plan.md')
  expect(text).toContain('![Sales \\[2026\\]](images/image.png)')
  expect(sent.map((file) => file.name)).toContain('images/image.png')
})

test('dropped or chosen pictures go into the text, one undo takes them back, and other image types are refused', async () => {
  await mount()
  await openDialog()
  drop(dialog().element(), [picture('one.png'), picture('two.png')])
  await expect.element(imageDescription('two.png')).toBeVisible()
  await userEvent.keyboard('{ControlOrMeta>}z{/ControlOrMeta}')
  await expect.element(imageDescription('one.png')).not.toBeInTheDocument()

  drop(dialog().element(), [
    new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }),
  ])
  await expect
    .element(
      dialog()
        .getByText(
          translated('upload.error.unsupportedImage', { name: 'logo.svg' }),
        )
        .first(),
    )
    .toBeVisible()

  await pick(html('report.html'))
  await userEvent.upload(fileInput(), picture('three.png'))
  await expect.element(imageDescription('three.png')).toBeVisible()
  expect(await sentText()).toBe('![](images/three.png)\n')
})

test('a copied file is chosen on paste', async () => {
  await mount()
  await openDialog()
  paste({}, [html('copied.html')])
  await expect.element(dialog().getByText('copied.html')).toBeVisible()
})

test('on a phone the controls are 44px tall and long text scrolls inside a full-screen dialog', async () => {
  await page.viewport(375, 667)
  await mount()
  await openDialog()
  await write('# Long\n'.repeat(400))
  for (const control of [
    dialog().getByRole('button', {
      name: en['upload.dialog.pickFile'],
      exact: true,
    }),
    dialog().getByRole('button', {
      name: en['upload.dialog.pickFolder'],
      exact: true,
    }),
    audience(),
    submit(),
  ])
    await expect
      .poll(() => control.element().getBoundingClientRect().height)
      .toBeGreaterThanOrEqual(44)
  const field = markdown().element().parentElement!
  expect(field.scrollHeight).toBeGreaterThan(field.clientHeight)
  expect(dialogHeight()).toBe(667)
})

test('the way to connect an AI stays in view with the text, without leaving the dialog or taking its first focus', async () => {
  await mount()
  await openDialog()
  await expect.element(markdown()).toHaveFocus()
  const connect = () =>
    dialog().getByRole('link', {
      name: startingWith(en['home.ai.connect']),
    })
  await expect.element(connect()).toHaveAttribute('href', '/connect')
  await expect.element(connect()).toHaveAttribute('target', '_blank')
  await write('# Copied from an AI')
  await expect.element(connect()).toBeVisible()
  await pick(html('report.html'))
  await expect.element(connect()).toBeVisible()
})

test('added people survive a look at another audience, and are not sent with it', async () => {
  await mount({ defaultVisibility: 'private' })
  await openDialog()
  await write('# Shared')
  await audience().click()
  await page.getByRole('combobox').fill('first@example.com')
  await userEvent.keyboard('{Enter}')
  await audienceOption(en['upload.visibility.workspace']).click()
  await expect
    .element(page.getByText('first@example.com', { exact: true }))
    .not.toBeInTheDocument()
  await audienceOption(en['upload.audience.private']).click()
  await expect
    .element(page.getByText('first@example.com', { exact: true }))
    .toBeVisible()
  await audienceOption(en['upload.visibility.workspace']).click()
  await userEvent.keyboard('{Escape}')
  await submit().click()
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  const body = network.calls[0]?.body as FormData
  expect(JSON.stringify(Array.from(body.entries()))).not.toContain(
    'first@example.com',
  )
})

test('a name that was never chosen from the suggestions stops the upload', async () => {
  await mount({ defaultVisibility: 'private' })
  await openDialog()
  await write('# Shared')
  await audience().click()
  await page.getByRole('combobox').fill('Sato')
  await audience().click({ force: true })
  await submit().click()
  await expect.element(audience()).toHaveFocus()
  await expect
    .element(audience())
    .toHaveAccessibleDescription(startingWith('Choose “Sato”'))
  expect(network.calls).toHaveLength(0)
})

test('Control+Enter uploads a chosen file', async () => {
  await mount()
  await openDialog()
  drop(dialog().element(), [html('report.html')])
  await expect.element(submit()).toHaveFocus()
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  await expect.element(page.getByText('Opened artifact')).toBeInTheDocument()
  expect(network.calls).toHaveLength(1)
})
