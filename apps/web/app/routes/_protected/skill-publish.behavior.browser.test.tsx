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
import { TooltipProvider } from '@artifactshare/ui/tooltip'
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
const FOUND: Extract<SkillSourceCheck, { ok: true }> = {
  ok: true,
  skill: {
    name: 'meeting-minutes',
    description: 'Turns a meeting into minutes.',
    fileCount: 3,
    scriptCount: 0,
    source: {
      repository: 'acme/skills',
      path: 'skills/minutes',
      ref: 'main',
      commit: false,
    },
  },
  followsByDefault: true,
  projects: [],
  existing: {},
}
const EMPTY: SkillsPageData = {
  setup: 'done',
  catalog: {
    skills: [],
    chain: { project: null, user: null, workspace: null, effective: null },
  },
  officials: [],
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
  repositories = [],
}: {
  locale?: Locale
  check?: Check
  publish?: Publish
  repositories?: string[]
} = {}) {
  copy = bindI18n(locale).t
  const checked: string[] = []
  const posted: FormData[] = []
  const network = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input), location.href)
    if (url.pathname === '/api/skills/github-repositories')
      return Response.json({ repositories })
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
const audienceField = () =>
  page.getByRole('combobox', { name: copy('skills.publish.audience.label') })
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

test('clicking a button after typing the URL does not read GitHub, but tabbing onto one does', async () => {
  const { checked } = await mount()
  const cancel = () =>
    dialog().getByRole('button', { name: copy('skills.publish.cancel') })
  await openDialog()
  await urlField().fill(FOLDER)
  await cancel().click()
  await expect.element(dialog()).not.toBeInTheDocument()
  expect(checked).toEqual([])

  await openDialog()
  await urlField().fill(FOLDER)
  await userEvent.tab()
  await expect.element(cancel()).toHaveFocus()
  await expect.element(found()).toBeVisible()
  expect(checked).toEqual([FOLDER])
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
  await expect.element(audienceField()).toHaveFocus()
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
  await expect.element(audienceField()).toHaveFocus()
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
  await mount()
  clickWithoutFocus(opener())
  await expect.element(dialog()).toBeVisible()
  await expect.element(urlField()).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(opener()).toHaveFocus()
})

const DOCS = { id: 'p1', name: 'Docs team' }
const OLD_SOURCE = {
  repository: 'acme/old',
  path: 'minutes',
  ref: null,
  commit: false,
}
const MINE = {
  id: 's1',
  version: 3,
  updatedAt: '2026-12-01T00:00:00.000Z',
  sameFiles: false,
  source: FOUND.skill.source,
  sourceChanges: false,
  follows: false,
}
const NOTHING = { own: null, moved: null, blocked: null, separate: [] }
type Existing = typeof FOUND.existing

function foundWith(
  existing: Existing,
  skill: Partial<typeof FOUND.skill> = {},
): SkillSourceCheck {
  return {
    ...FOUND,
    skill: { ...FOUND.skill, ...skill },
    projects: [DOCS],
    existing,
  }
}

const NAME = 'meeting-minutes'
const alreadyPosted = () =>
  page.getByRole('heading', {
    name: copy('skills.publish.github.existing', { name: NAME }),
  })
const newVersionButton = () =>
  page.getByRole('button', {
    name: copy('skills.publish.submitVersion'),
    exact: true,
  })
const openSkill = () =>
  page.getByRole('link', {
    name: copy('skills.publish.openSkill', { name: NAME }),
    exact: true,
  })
const keepChoice = () =>
  page.getByRole('radio', {
    name: new RegExp(`^${escaped(copy('skills.publish.follow.off'))}`),
  })
const projectChoice = () => copy('skills.audience.project', { name: DOCS.name })

async function checkFolder(source = FOLDER) {
  await openDialog()
  await urlField().fill(source)
  await userEvent.tab()
}

async function chooseAudience(name: string) {
  await audienceField().click()
  await page.getByRole('option', { name, exact: true }).click()
}

function timesSaid(text: string) {
  const live = [
    ...document.querySelectorAll('[role="status"], [role="alert"]'),
  ].filter((region) => region.textContent?.includes(text)).length
  const focused = document.activeElement
  const described = (focused?.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .some((id) => document.getElementById(id)?.textContent?.includes(text))
  return live + (described ? 1 : 0)
}

test('a name already posted there says the post adds the next version to that skill, keeps its follow setting, and names the button for it', async () => {
  const { posted } = await mount({
    check: async () => foundWith({ '': { ...NOTHING, own: MINE } }),
  })
  await checkFolder()

  const update = copy('skills.publish.outcome.update', {
    name: NAME,
    next: '4',
  })
  await expect.element(alreadyPosted()).toBeVisible()
  await expect.element(page.getByText(update, { exact: true })).toBeVisible()
  await expect.element(openSkill()).toHaveAttribute('href', '/skills/s1')
  await expect.element(postButton()).not.toBeInTheDocument()
  await expect
    .element(newVersionButton())
    .toHaveAccessibleDescription(new RegExp(escaped(update)))
  await expect
    .element(audienceField())
    .toHaveAccessibleDescription(new RegExp(escaped(update)))
  await expect.element(keepChoice()).toBeChecked()
  await expect
    .element(
      dialog()
        .getByRole('status')
        .filter({
          hasText: new RegExp(`already posted\\. ${escaped(update)}`, 'u'),
        }),
    )
    .toBeInTheDocument()
  expect(timesSaid(update)).toBe(1)

  const changes = copy('skills.publish.follow.changes', {
    name: NAME,
    current: copy('skills.publish.follow.off'),
    next: copy('skills.publish.follow.on'),
  })
  await expect.element(page.getByText(changes)).not.toBeInTheDocument()
  await page.viewport(1280, 860)
  await followChoice().click()
  const warning = dialog().getByRole('status').filter({ hasText: changes })
  await expect.element(warning).toBeVisible()
  const footer = document.querySelector('[data-slot="dialog-footer"]')
  expect(warning.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    footer?.getBoundingClientRect().top ?? 0,
  )
  await expect
    .element(
      page.getByRole('group', { name: copy('skills.publish.follow.legend') }),
    )
    .toHaveAccessibleDescription(changes)
  await newVersionButton().click()
  await expect.element(page.getByText('The posted skill')).toBeVisible()
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('follow')).toBe('follow')
  expect(posted[0]?.get('projectId')).toBe('')
})

test('the same files as the current version offer to open the skill instead of posting, and Enter in the URL goes to that link, on a phone in Japanese', async () => {
  await page.viewport(390, 844)
  const { posted } = await mount({
    locale: 'ja',
    check: async () =>
      foundWith({ '': { ...NOTHING, own: { ...MINE, sameFiles: true } } }),
  })
  await checkFolder()

  await expect.element(alreadyPosted()).toBeVisible()
  await expect
    .element(page.getByText(copy('skills.publish.outcome.same', { n: '3' })))
    .toBeVisible()
  expect(document.getElementById('skill-source-outcome')?.textContent).toBe(
    copy('skills.publish.outcome.same', { n: '3' }),
  )
  await expect.element(openSkill()).toHaveAttribute('href', '/skills/s1')
  await expect
    .element(dialog().getByRole('button', { name: /投稿/u }))
    .not.toBeInTheDocument()
  await expect.element(followChoice()).not.toBeInTheDocument()
  const spoken = [
    ...dialog().getByRole('status').elements(),
    document.getElementById(
      urlField().element().getAttribute('aria-describedby') ?? '',
    ),
  ].map((node) => node?.textContent ?? '')
  expect(spoken.join('')).toContain('。')
  expect(spoken.filter((text) => /。 /u.test(text))).toEqual([])

  await urlField().click()
  await userEvent.keyboard('{Enter}')
  await expect.element(openSkill()).toHaveFocus()
  await expect.element(dialog()).toBeVisible()
  expect(posted).toHaveLength(0)
})

test('a different GitHub folder for the same skill names the old and the new source in words, and the same files only switch the source', async () => {
  const FROM_COMPUTER = `${FOLDER}-copy`
  await mount({
    check: async (source) =>
      foundWith({
        '':
          source === FOLDER
            ? {
                ...NOTHING,
                own: { ...MINE, sourceChanges: true, source: OLD_SOURCE },
              }
            : {
                ...NOTHING,
                own: {
                  ...MINE,
                  sameFiles: true,
                  sourceChanges: true,
                  source: null,
                  follows: null,
                },
              },
      }),
  })
  await checkFolder()
  const switches = copy('skills.publish.outcome.sourceSwitch', {
    old: 'acme/old › minutes',
    new: 'acme/skills › skills/minutes · main',
  })
  await expect.element(page.getByText(switches)).toBeVisible()
  await expect.element(newVersionButton()).toBeVisible()
  await expect.element(keepChoice()).toBeChecked()

  await urlField().fill(FROM_COMPUTER)
  await userEvent.tab()
  await expect
    .element(
      page.getByText(
        copy('skills.publish.outcome.sourceAdd', {
          new: 'acme/skills › skills/minutes · main',
        }),
      ),
    )
    .toBeVisible()
  await expect.element(page.getByText(switches)).not.toBeInTheDocument()
  await expect
    .element(
      page.getByRole('button', {
        name: copy('skills.publish.submitSource'),
        exact: true,
      }),
    )
    .toBeVisible()
  await expect.element(followChoice()).toBeChecked()
})

test('a URL at one commit names the commit and starts on staying at this version', async () => {
  await mount({
    check: async () =>
      foundWith(
        {
          '': {
            ...NOTHING,
            own: { ...MINE, follows: true, sourceChanges: true },
          },
        },
        {
          source: {
            repository: 'acme/skills',
            path: 'skills/minutes',
            ref: '66f709e',
            commit: true,
          },
        },
      ),
  })
  await checkFolder(
    `https://github.com/acme/skills/tree/${'6'.repeat(40)}/skills/minutes`,
  )
  await expect
    .element(
      page.getByText(
        copy('skills.publish.outcome.sourceSwitch', {
          old: 'acme/skills › skills/minutes · main',
          new: 'acme/skills › skills/minutes · commit 66f709e',
        }),
      ),
    )
    .toBeVisible()
  await expect.element(keepChoice()).toBeChecked()
  await expect
    .element(
      page.getByText(
        copy('skills.publish.follow.changes', {
          name: NAME,
          current: copy('skills.publish.follow.on'),
          next: copy('skills.publish.follow.off'),
        }),
      ),
    )
    .toBeVisible()
})

test('choosing who can use it tells what posting does there right under the choice, says it once, and links another member’s skill of the same name', async () => {
  const { posted } = await mount({
    check: async () =>
      foundWith({
        p1: {
          ...NOTHING,
          separate: [{ id: 's9', ownerName: 'Sato', mine: false }],
        },
      }),
  })
  await checkFolder()
  await expect.element(found()).toBeVisible()
  expect(document.getElementById('skill-source-outcome')?.textContent).toBe('')
  await expect
    .element(dialog().getByRole('link', { name: copy('skills.publish.howTo') }))
    .toHaveAttribute('href', '/skills/about')
  expect(
    dialog()
      .getByRole('link', { name: copy('skills.aboutLink') })
      .elements(),
  ).toHaveLength(0)

  await chooseAudience(projectChoice())
  const separate = copy('skills.publish.outcome.separate', {
    place: copy('skills.publish.place.project', { name: DOCS.name }),
    owner: 'Sato',
    name: NAME,
  })
  await expect.element(page.getByText(separate)).toBeVisible()
  await expect.element(audienceField()).toHaveFocus()
  await expect
    .element(audienceField())
    .toHaveAccessibleDescription(new RegExp(escaped(separate)))
  expect(timesSaid(separate)).toBe(1)
  const link = page.getByRole('link', {
    name: copy('skills.publish.separate.link', { owner: 'Sato', name: NAME }),
  })
  await expect.element(link).toHaveAttribute('href', '/skills/s9')
  const select = audienceField().element().getBoundingClientRect()
  const said = document
    .getElementById('skill-source-outcome')!
    .getBoundingClientRect()
  expect(said.top - select.bottom).toBeGreaterThanOrEqual(0)
  expect(said.top - select.bottom).toBeLessThan(24)
  await userEvent.tab()
  await expect.element(link).toHaveFocus()

  await chooseAudience(copy('skills.audience.onlyMe'))
  await expect.element(page.getByText(separate)).not.toBeInTheDocument()
  await chooseAudience(projectChoice())
  await postButton().click()
  await expect.element(page.getByText('The posted skill')).toBeVisible()
  expect(posted[0]?.get('projectId')).toBe('p1')
})

test('editing the URL after choosing who can use it keeps that choice', async () => {
  const { posted } = await mount({ check: async () => foundWith({}) })
  await checkFolder()
  await chooseAudience(projectChoice())
  await urlField().fill(`${FOLDER}-copy`)
  await userEvent.tab()
  await expect.element(found()).toBeVisible()
  await expect.element(audienceField()).toHaveTextContent(projectChoice())
  await postButton().click()
  await expect.element(page.getByText('The posted skill')).toBeVisible()
  expect(posted[0]?.get('projectId')).toBe('p1')
})

test('many skills of the same name there are linked three at a time with a count of the rest', async () => {
  await mount({
    check: async () =>
      foundWith({
        '': {
          ...NOTHING,
          separate: ['s5', 's6', 's7', 's8', 's9'].map((id) => ({
            id,
            ownerName: null,
            mine: true,
          })),
        },
      }),
  })
  await checkFolder()
  await expect
    .element(
      page.getByText(
        copy('skills.publish.outcome.separateMany', {
          place: copy('skills.publish.place.onlyMe'),
          name: NAME,
        }),
      ),
    )
    .toBeVisible()
  expect(
    dialog()
      .getByRole('link', {
        name: copy('skills.publish.separate.linkMine', { name: NAME }),
      })
      .elements(),
  ).toHaveLength(3)
  await expect
    .element(page.getByText(copy('skills.publish.separate.more', { n: '2' })))
    .toBeVisible()
})

test('a skill moved away from where it would go says where it is now, offers that place, and posts nothing here', async () => {
  const { posted } = await mount({
    check: async () =>
      foundWith({
        '': {
          ...NOTHING,
          moved: {
            id: 's1',
            to: { kind: 'project', id: DOCS.id, name: DOCS.name },
          },
        },
        p1: {
          ...NOTHING,
          own: { ...MINE, id: 's2', version: 1, follows: true },
          separate: [{ id: 's1', ownerName: 'Me', mine: true }],
        },
      }),
  })
  await checkFolder()
  const docs = copy('skills.publish.place.project', { name: DOCS.name })
  await expect
    .element(
      page.getByRole('heading', {
        name: copy('skills.publish.github.moved', { name: NAME, place: docs }),
      }),
    )
    .toBeVisible()
  await expect.element(alreadyPosted()).not.toBeInTheDocument()
  await expect
    .element(
      page.getByText(
        copy('skills.publish.outcome.moved', {
          from: copy('skills.publish.place.onlyMe'),
        }),
      ),
    )
    .toBeVisible()
  await expect.element(openSkill()).toHaveAttribute('href', '/skills/s1')
  await expect.element(postButton()).not.toBeInTheDocument()

  const choose = page.getByRole('button', {
    name: copy('skills.publish.choosePlace', { place: docs }),
  })
  await choose.click()
  await expect.element(audienceField()).toHaveFocus()
  await expect.element(audienceField()).toHaveTextContent(projectChoice())
  const also = copy('skills.publish.outcome.alsoSeparateMine', {
    place: docs,
    name: NAME,
  })
  await expect.element(page.getByText(also)).toBeVisible()
  expect(timesSaid(also)).toBe(1)
  await expect.element(alreadyPosted()).toBeVisible()
  await expect.element(followChoice()).toBeChecked()
  await newVersionButton().click()
  await expect.element(page.getByText('The posted skill')).toBeVisible()
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('projectId')).toBe('p1')
})

test('a place where posting would be refused says why before posting, and Post moves to the choice instead of sending', async () => {
  const { posted } = await mount({
    check: async () =>
      foundWith({ '': { ...NOTHING, blocked: 'key-kind-mismatch' } }),
  })
  await checkFolder()
  const why = copy('skills.publish.problem.keyKindMismatch')
  await expect.element(found()).toBeVisible()
  await expect.element(page.getByText(why)).toBeVisible()
  expect(document.getElementById('skill-source-outcome')?.textContent).toBe(why)
  await expect.element(followChoice()).not.toBeInTheDocument()
  await postButton().click()
  await expect.element(audienceField()).toHaveFocus()
  await expect
    .element(audienceField())
    .toHaveAccessibleDescription(new RegExp(escaped(why)))
  expect(posted).toHaveLength(0)

  await chooseAudience(projectChoice())
  await expect.element(page.getByText(why)).not.toBeInTheDocument()
  await postButton().click()
  await expect.element(page.getByText('The posted skill')).toBeVisible()
  expect(posted[0]?.get('projectId')).toBe('p1')
})

test('a post refused because the skill was moved meanwhile says so instead of a general failure', async () => {
  await mount({
    publish: async () =>
      data(
        { ok: false, code: 'key-target-moved', intent: 'publish' },
        { status: 409 },
      ),
  })
  await checkFolder()
  await expect.element(found()).toBeVisible()
  await postButton().click()
  await expect
    .element(
      dialog()
        .getByRole('alert')
        .getByText(copy('skills.publish.problem.keyTargetMoved')),
    )
    .toBeVisible()
})

test('a long description shows the part an AI tool may cut it to, and says to open with what the skill makes', async () => {
  const lead = 'Writes the weekly sales report from the CRM export, with one '
  const description = `${lead}chart per region and the numbers that moved most since last week.`
  await mount({
    check: async () => ({ ...FOUND, skill: { ...FOUND.skill, description } }),
  })
  await openDialog()

  await urlField().fill(FOLDER)
  await postButton().click()

  await expect.element(found()).toHaveFocus()
  await expect
    .element(dialog().getByText(lead.slice(0, 60), { exact: true }))
    .toBeVisible()
  await expect
    .element(dialog().getByText(copy('skills.publish.github.descriptionLead')))
    .toBeVisible()
})

test('a short description shows no hint about cut descriptions', async () => {
  await mount({ check: async () => FOUND })
  await openDialog()

  await urlField().fill(FOLDER)
  await postButton().click()

  await expect.element(found()).toHaveFocus()
  expect(
    document.body.textContent?.includes(
      copy('skills.publish.github.descriptionLead'),
    ),
  ).toBe(false)
})

test('offers the repositories the workspace can read as suggestions, and typing still checks the URL', async () => {
  const { checked } = await mount({
    repositories: ['acme/private-skills', 'acme/tools'],
  })
  await userEvent.click(opener())
  await expect.element(dialog()).toBeVisible()
  const field = page.getByRole('combobox', {
    name: copy('skills.publish.github.url'),
  })

  await expect
    .element(field)
    .toHaveAccessibleDescription(copy('skills.publish.github.suggestions'))
  const input = field.element() as HTMLInputElement
  expect(
    Array.from(input.list?.options ?? [], (option) => option.value),
  ).toEqual([
    'https://github.com/acme/private-skills',
    'https://github.com/acme/tools',
  ])

  await userEvent.fill(field, FOLDER)
  await userEvent.tab()
  await expect.poll(() => checked).toEqual([FOLDER])
})

test('shows no suggestions or their help when the workspace has none', async () => {
  await mount({ repositories: [] })
  await userEvent.click(opener())
  await expect.element(urlField()).toBeVisible()

  expect((urlField().element() as HTMLInputElement).list).toBeNull()
  expect(
    document.body.textContent?.includes(
      copy('skills.publish.github.suggestions'),
    ),
  ).toBe(false)
})
