import { parseSubmission, report } from '@conform-to/react/future'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  redirect,
  RouterProvider,
  useLoaderData,
} from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { TooltipProvider } from '~/components/ui/tooltip'
import { LocaleProvider } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'
import { bindI18n } from '~/lib/i18n'
import type { SkillSourceCheck } from '~/lib/skill-source-form'
import type { SkillsPageData } from './+lib/skills.server'
import type { Route } from './+types/skills'
import SkillsPage, { clientAction } from './skills'
import '~/app.css'

const BLOB_URL =
  'https://github.com/acme/skills/blob/main/skills/minutes/SKILL.md'
const FOLDER = 'https://github.com/acme/skills/tree/main/skills/minutes'
const STARTER = 'https://github.com/artifactshare/skills/tree/main/skills'
const FOUND: SkillSourceCheck = {
  ok: true,
  skill: {
    name: 'meeting-minutes',
    description: 'Turns a meeting into minutes.',
    fileCount: 3,
    scriptCount: 0,
  },
  followsByDefault: true,
  projects: [],
}
const EMPTY: SkillsPageData = {
  catalog: {
    skills: [],
    chain: { project: null, user: null, workspace: null, effective: null },
  },
}

type Check = (source: string) => Promise<SkillSourceCheck | Response>
type Publish = (form: FormData) => Promise<unknown>

let root: Root | undefined
let copy = bindI18n('en').t
afterEach(() => {
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function held<T>() {
  let release: (value: T) => void = () => {}
  const promise = new Promise<T>((resolve) => (release = resolve))
  return { promise, release: (value: T) => release(value) }
}

const lostConnection = async (): Promise<never> => {
  throw new TypeError('Failed to fetch')
}

function Page() {
  const loaderData = useLoaderData<SkillsPageData>()
  return <SkillsPage {...({ loaderData } as Route.ComponentProps)} />
}

async function mount({
  locale = 'en',
  check = async () => FOUND,
  publish = async () => redirect('/skills/s1'),
}: { locale?: Locale; check?: Check; publish?: Publish } = {}) {
  copy = bindI18n(locale).t
  const checked: string[] = []
  const posted: FormData[] = []
  const network = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input), location.href)
    if (url.pathname !== '/api/skills/source-check') return network(input)
    const source = url.searchParams.get('source') ?? ''
    checked.push(source)
    const answer = await check(source)
    return answer instanceof Response ? answer : Response.json(answer)
  })
  const router = createMemoryRouter(
    [
      {
        path: '/skills',
        Component: Page,
        loader: () => EMPTY,
        action: (args) =>
          clientAction({
            ...args,
            serverAction: async () => {
              const form = await args.request.formData()
              posted.push(form)
              return publish(form)
            },
          } as never),
      },
      { path: '/skills/:id', element: <p>The posted skill</p> },
    ],
    { initialEntries: ['/skills'] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () =>
    root?.render(
      <LocaleProvider locale={locale}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </LocaleProvider>,
    ),
  )
  await expect.element(opener()).toBeVisible()
  return { checked, posted }
}

const opener = () =>
  page.getByRole('button', { name: copy('skills.publish.open'), exact: true })
const dialog = () =>
  page.getByRole('dialog', { name: copy('skills.publish.title') })
const urlField = () =>
  page.getByRole('textbox', { name: copy('skills.publish.github.url') })
const postButton = () =>
  page.getByRole('button', { name: copy('skills.publish.submit'), exact: true })
const postingButton = () =>
  page.getByRole('button', { name: copy('skills.publish.submitting') })
const checkingButton = () =>
  page.getByRole('button', { name: copy('skills.publish.checking') })
const followChoice = () =>
  page.getByRole('radio', {
    name: new RegExp(`^${escaped(copy('skills.publish.follow.on'))}`),
  })
const retryButton = () =>
  page.getByRole('button', { name: copy('skills.publish.check.retry') })
const cancelButton = () =>
  page.getByRole('button', { name: copy('skills.publish.cancel') })
const found = () =>
  page.getByRole('heading', { name: copy('skills.publish.github.found') })

function announced(key: Parameters<typeof copy>[0]) {
  return dialog()
    .getByRole('status')
    .filter({ hasText: copy(key) })
}

function clickWithoutFocus(button: ReturnType<typeof page.getByRole>) {
  button.element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

async function openDialog() {
  await opener().click()
  await expect.element(dialog()).toBeVisible()
  await expect.element(urlField()).toHaveFocus()
}

function escaped(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function expectFieldError(key: Parameters<typeof copy>[0]) {
  await expect.element(urlField()).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(urlField())
    .toHaveAccessibleDescription(new RegExp(`^${escaped(copy(key))}`))
}

test('an empty or malformed URL sends nothing and keeps focus on the field with a message in the app language', async () => {
  const { checked, posted } = await mount()
  await openDialog()

  await postButton().click()
  await expect.element(urlField()).toHaveFocus()
  await expectFieldError('skills.publish.github.required')

  await urlField().fill('github.com/acme')
  await postButton().click()
  await expect.element(urlField()).toHaveFocus()
  await expectFieldError('skills.publish.problem.invalidSource')

  await userEvent.tab()
  expect(checked).toEqual([])
  expect(posted).toHaveLength(0)
  await expect.element(dialog()).toBeVisible()
})

test('a press on Post straight from the field is not lost when leaving the field would show a message', async () => {
  await page.viewport(390, 844)
  const { checked, posted } = await mount()
  await openDialog()

  await urlField().fill('https://gitlab.com/acme/skills')
  await postButton().click()
  await expect.element(urlField()).toHaveFocus()
  await expectFieldError('skills.publish.problem.invalidSource')
  expect(checked).toEqual([])
  expect(posted).toHaveLength(0)
})

test('a URL without https:// is read, and a file page other than SKILL.md says which URL to use', async () => {
  const { checked, posted } = await mount()
  await openDialog()

  await urlField().fill('https://github.com/acme/skills/blob/main/README.md')
  await postButton().click()
  await expect.element(urlField()).toHaveFocus()
  await expectFieldError('skills.publish.problem.notSkillFile')
  expect(checked).toEqual([])

  await urlField().fill('github.com/acme/skills/tree/main/skills/minutes')
  await userEvent.tab()
  await expect.element(found()).toBeVisible()
  await expect.element(urlField()).not.toHaveAttribute('aria-invalid')
  expect(checked).toEqual([FOLDER])
  expect(posted).toHaveLength(0)
})

test('a SKILL.md page URL is read as its folder, and GitHub is read when the field is left, not on each key', async () => {
  const { checked, posted } = await mount()
  await openDialog()

  await userEvent.type(urlField(), BLOB_URL)
  expect(checked).toEqual([])
  await userEvent.tab()
  await expect.element(found()).toBeVisible()
  await expect
    .element(announced('skills.publish.github.found'))
    .not.toHaveTextContent('meeting-minutes')
  expect(found().element().closest('[aria-live], [role="status"]')).toBeNull()
  expect(checked).toEqual([FOLDER])

  await userEvent.clear(urlField())
  await userEvent.type(urlField(), BLOB_URL)
  await userEvent.tab()
  await expect.element(found()).toBeVisible()
  expect(checked).toEqual([FOLDER])
  await postButton().click()
  await expect.element(page.getByText('The posted skill')).toBeVisible()
  expect(checked).toEqual([FOLDER])
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('source')).toBe(BLOB_URL)
  expect(posted[0]?.get('follow')).toBe('follow')
})

test('a problem GitHub reports lands on the field in Japanese, is read again on submit, and clears on edit', async () => {
  const { checked, posted } = await mount({
    locale: 'ja',
    check: async () => ({ ok: false, problem: 'skill-md-missing' }),
  })
  await openDialog()

  await urlField().fill(FOLDER)
  await userEvent.tab()
  await expectFieldError('skills.publish.problem.skillMdMissing')
  await expect
    .element(announced('skills.publish.problem.skillMdMissing'))
    .toBeInTheDocument()
  expect(checked).toEqual([FOLDER])

  await postButton().click()
  await expect.element(urlField()).toHaveFocus()
  await expectFieldError('skills.publish.problem.skillMdMissing')
  expect(checked).toEqual([FOLDER, FOLDER])
  expect(posted).toHaveLength(0)

  await userEvent.type(urlField(), '/')
  await expectFieldError('skills.publish.problem.skillMdMissing')
  await userEvent.type(urlField(), 'v2')
  await expect.element(urlField()).not.toHaveAttribute('aria-invalid')
  await expect
    .element(page.getByText(copy('skills.publish.problem.skillMdMissing')))
    .not.toBeInTheDocument()
  expect(checked).toHaveLength(2)
})

test('Post before GitHub is read shows what was found and the choices, and posts only when pressed again', async () => {
  const answer = held<SkillSourceCheck>()
  const { checked, posted } = await mount({ check: () => answer.promise })
  await openDialog()

  await urlField().fill(FOLDER)
  await postButton().click()
  await expect
    .element(checkingButton())
    .toHaveAttribute('aria-disabled', 'true')
  await expect
    .element(
      dialog()
        .getByRole('status')
        .filter({ hasText: copy('skills.publish.checking') }),
    )
    .toBeInTheDocument()
  await expect.element(urlField()).toHaveAttribute('readonly')
  clickWithoutFocus(checkingButton())
  expect(posted).toHaveLength(0)

  answer.release(FOUND)
  await expect.element(found()).toHaveFocus()
  await expect.element(followChoice()).toBeChecked()
  await userEvent.tab()
  await expect.element(followChoice()).toHaveFocus()
  expect(checked).toEqual([FOLDER])
  expect(posted).toHaveLength(0)

  await postButton().click()
  await expect.element(page.getByText('The posted skill')).toBeVisible()
  expect(checked).toEqual([FOLDER])
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('source')).toBe(FOLDER)
  expect(posted[0]?.get('follow')).toBe('follow')
})

test('Enter while GitHub is being read waits on the same read, then shows the result without posting', async () => {
  const answer = held<SkillSourceCheck>()
  const { checked, posted } = await mount({ check: () => answer.promise })
  await openDialog()

  await urlField().fill(FOLDER)
  await userEvent.tab()
  await expect
    .element(announced('skills.publish.github.loading'))
    .toBeInTheDocument()
  await urlField().click()
  await userEvent.keyboard('{Enter}')
  await expect.element(checkingButton()).toBeVisible()
  expect(posted).toHaveLength(0)

  answer.release(FOUND)
  await expect.element(found()).toHaveFocus()
  await userEvent.tab()
  await expect.element(followChoice()).toHaveFocus()
  expect(checked).toEqual([FOLDER])
  expect(posted).toHaveLength(0)
})

test('Post before GitHub is read puts focus on the field when GitHub reports a problem', async () => {
  const { checked, posted } = await mount({
    check: async () => ({ ok: false, problem: 'folder-not-found' }),
  })
  await openDialog()

  await urlField().fill(FOLDER)
  await postButton().click()
  await expect.element(urlField()).toHaveFocus()
  await expectFieldError('skills.publish.problem.folderNotFound')
  expect(checked).toEqual([FOLDER])
  expect(posted).toHaveLength(0)
})

test('a lost connection keeps the dialog and the URL, says so in view on a phone, and lets the person try again', async () => {
  await page.viewport(390, 844)
  let reply: Check = lostConnection
  const { checked, posted } = await mount({
    check: (source) => reply(source),
    publish: lostConnection,
  })
  await openDialog()

  await urlField().fill(FOLDER)
  await userEvent.tab()
  await expect
    .element(retryButton())
    .toHaveAccessibleDescription(copy('settings.submissionInterrupted'))

  reply = async () => FOUND
  await retryButton().click()
  await expect.element(found()).toBeVisible()
  expect(checked).toEqual([FOLDER, FOLDER])

  await postButton().click()
  await expect
    .element(
      dialog()
        .getByRole('alert')
        .getByText(copy('settings.submissionInterrupted')),
    )
    .toBeVisible()
  await expect.element(urlField()).toHaveValue(FOLDER)
  await expect.element(postButton()).not.toHaveAttribute('aria-disabled')
  const footer = document.querySelector('[data-slot="dialog-footer"]')
  const message = dialog().getByRole('alert').element()
  expect(message.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    footer?.getBoundingClientRect().top ?? 0,
  )
  expect(posted).toHaveLength(1)

  await postButton().click()
  await vi.waitFor(() => expect(posted).toHaveLength(2))
  await expect.element(dialog()).toBeVisible()
})

test('a check that could not run leaves the URL unmarked, says why, and Try again reads GitHub again', async () => {
  let reply: Check = lostConnection
  const { checked, posted } = await mount({ check: (source) => reply(source) })
  await openDialog()

  await urlField().fill(FOLDER)
  await userEvent.tab()
  await expect
    .element(page.getByText(copy('settings.submissionInterrupted')).first())
    .toBeVisible()
  await expect
    .element(announced('settings.submissionInterrupted'))
    .toBeInTheDocument()
  await expect.element(urlField()).not.toHaveAttribute('aria-invalid')

  reply = async () => new Response('Internal error', { status: 500 })
  await postButton().click()
  await expect.element(retryButton()).toHaveFocus()
  await expect
    .element(retryButton())
    .toHaveAccessibleDescription(copy('skills.publish.check.unavailable'))
  await expect.element(urlField()).not.toHaveAttribute('aria-invalid')
  expect(checked).toEqual([FOLDER, FOLDER])

  reply = async () => new Response('Not found', { status: 404 })
  await retryButton().click()
  await expect.element(urlField()).toHaveFocus()
  await expect
    .element(announced('skills.publish.check.unavailable'))
    .toBeInTheDocument()

  reply = async () => FOUND
  await retryButton().click()
  await expect.element(found()).toBeVisible()
  expect(checked).toEqual([FOLDER, FOLDER, FOLDER, FOLDER])
  expect(posted).toHaveLength(0)
})

test('a check refused for an ended session says so in Japanese and offers signing in again', async () => {
  const { posted } = await mount({
    locale: 'ja',
    check: async () => new Response('Unauthorized', { status: 401 }),
  })
  await openDialog()

  await urlField().fill(FOLDER)
  await postButton().click()
  const signIn = page.getByRole('link', { name: copy('reauth.cta') })
  await expect.element(signIn).toHaveFocus()
  await expect
    .element(signIn)
    .toHaveAccessibleDescription(copy('skills.publish.check.signedOut'))
  await expect.element(signIn).toHaveAttribute('href', '/?next=%2Fskills')
  await expect.element(urlField()).not.toHaveAttribute('aria-invalid')
  expect(posted).toHaveLength(0)
})

test('while posting, a second click sends nothing and the dialog stays open', async () => {
  const answer = held<Response>()
  const { posted } = await mount({ publish: () => answer.promise })
  await openDialog()

  await urlField().fill(FOLDER)
  await userEvent.tab()
  await expect.element(found()).toBeVisible()
  await postButton().dblClick()
  await expect.element(postingButton()).toBeVisible()
  clickWithoutFocus(postingButton())
  await userEvent.keyboard('{Escape}')
  clickWithoutFocus(cancelButton())
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  await expect.element(cancelButton()).toHaveAttribute('aria-disabled', 'true')
  await expect.element(urlField()).toHaveAttribute('readonly')
  expect(posted).toHaveLength(1)

  answer.release(redirect('/skills/s1'))
  await expect.element(page.getByText('The posted skill')).toBeVisible()
  expect(posted).toHaveLength(1)
})

test('a field error from the server marks the URL field and a refusal stays a message for the form', async () => {
  let reply: Publish = async (form) =>
    data(
      {
        intent: 'publish',
        result: report(parseSubmission(form), {
          error: {
            fieldErrors: { source: ['skills.publish.problem.folderNotFound'] },
          },
        }),
      },
      { status: 400 },
    )
  const { posted } = await mount({ publish: (form) => reply(form) })
  await openDialog()

  await urlField().fill(FOLDER)
  await userEvent.tab()
  await expect.element(found()).toBeVisible()
  await postButton().click()
  await expect.element(urlField()).toHaveFocus()
  await expectFieldError('skills.publish.problem.folderNotFound')

  reply = async () =>
    data(
      { ok: false, code: 'self-upload-disabled', intent: 'publish' },
      { status: 403 },
    )
  await postButton().click()
  await expect
    .element(
      dialog()
        .getByRole('alert')
        .getByText(copy('skills.publish.problem.selfUploadDisabled')),
    )
    .toBeVisible()
  expect(posted).toHaveLength(2)
})

test('closing returns focus to the button that opened the dialog, even when the click did not focus it', async () => {
  const { checked } = await mount()
  clickWithoutFocus(opener())
  await expect.element(dialog()).toBeVisible()
  await expect.element(urlField()).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(opener()).toHaveFocus()

  const starter = page.getByRole('button', {
    name: copy('skills.starter.copyNamed', {
      title: copy('skills.starter.minutes.title'),
    }),
  })
  clickWithoutFocus(starter)
  await expect.element(dialog()).toBeVisible()
  await expect.element(urlField()).toHaveFocus()
  await expect.element(urlField()).toHaveValue(`${STARTER}/meeting-minutes`)
  await expect.element(found()).toBeVisible()
  expect(checked).toEqual([`${STARTER}/meeting-minutes`])
  await cancelButton().click()
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(starter).toHaveFocus()
})
