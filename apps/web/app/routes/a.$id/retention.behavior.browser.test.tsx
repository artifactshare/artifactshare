import { LocaleProvider } from '~/hooks/use-t'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router'
import { VersionWidget } from './+components/version-widget'
import { HistoryPanel, HistoryPanelBody } from './+components/history-panel'
import type { TKey } from '~/i18n/messages'
import { bindI18n as bindTestI18n } from '~/lib/i18n'
import { RetentionEditor } from './+components/retention-editor'
import ViewerRoute from './+viewer'
import {
  expectCentredBeside,
  expectReadAndStackedInOrder,
  waitForBrowserLayout,
} from '~/test/browser-layout'
import { withReproHeldPortMessages } from '~/test/repro-hold'
import '~/app.css'

const state = vi.hoisted(() => ({
  revalidate: vi.fn(),
  locale: 'en' as 'en' | 'ja',
}))
vi.mock('react-router', async (original) => ({
  ...(await original<typeof import('react-router')>()),
  useRevalidator: () => ({ revalidate: state.revalidate }),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root
let host: HTMLDivElement
let router: ReturnType<typeof createMemoryRouter> | undefined
let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  state.locale = 'en'
  state.revalidate.mockReset()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  router?.dispose()
  router = undefined
  host.remove()
  vi.unstubAllGlobals()
  await page.viewport(1280, 800)
})
function copy(key: TKey) {
  return bindTestI18n(state.locale).t(key)
}
function saveButton() {
  return page.getByRole('button', {
    name: copy('vw.retentionSave'),
    exact: true,
  })
}
function changeButton() {
  return page.getByRole('button', {
    name: copy('vw.retentionChangeLabel'),
    exact: true,
  })
}
function toggle() {
  return document.querySelector<HTMLButtonElement>('[data-retention-change]')!
}
function editorForm() {
  return document.getElementById(
    toggle().getAttribute('aria-controls')!,
  ) as HTMLFormElement
}
function retentionStatus() {
  return document.querySelector('[data-retention-status]')!
}
function savedStatus() {
  return document.querySelector<HTMLElement>('[data-retention-saved]')!
}
function countInput() {
  return page.getByRole('spinbutton', { name: 'Number of versions to keep' })
}
function cancelButton() {
  return Array.from(editorForm().querySelectorAll('button')).find(
    (button) => button.textContent === copy('confirm.cancel'),
  )!
}
function described(element: Element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}
function pendingResponse() {
  let finish: (value: Response) => void = () => {
    throw new Error('request not started')
  }
  const promise = new Promise<Response>((resolve) => {
    finish = resolve
  })
  return { promise, finish: (value: Response) => finish(value) }
}
const versions = [
  {
    id: 'v1',
    ordinal: 1,
    createdAt: '2026-05-29T00:00:00.000Z',
    sizeBytes: 1024,
    isCurrent: true,
  },
]
async function mount(
  retainVersions: number | null = null,
  expand = true,
  publisherManaged = false,
  rows: typeof versions = versions,
) {
  await act(async () =>
    root.render(
      <LocaleProvider locale={state.locale}>
        <HistoryPanelBody
          artifactId="abc123def4"
          canChangeRetention
          retainVersions={retainVersions}
          publisherManaged={publisherManaged}
          versions={rows}
          canReplaceFile={false}
          active={false}
          uploading={false}
          inputRef={{ current: null }}
          replaceMode="single"
          setLocalDropActive={() => {}}
          submitFiles={() => {}}
          locale={state.locale}
          t={bindTestI18n(state.locale).t}
        />
      </LocaleProvider>,
    ),
  )
  await waitForBrowserLayout()
  const change = changeButton().query()
  if (expand && change?.getAttribute('aria-expanded') === 'false')
    await changeButton().click()
}
async function mountPanel(
  retainVersions: number | null,
  onOpenChange: (open: boolean) => void,
) {
  await act(async () =>
    root.render(
      <LocaleProvider locale={state.locale}>
        <HistoryPanel
          open
          onOpenChange={onOpenChange}
          artifactId="abc123def4"
          canChangeRetention
          canReplaceFile={false}
          replaceMode="single"
          onSubmit={() => {}}
          retainVersions={retainVersions}
          versions={versions}
        />
      </LocaleProvider>,
    ),
  )
  await waitForBrowserLayout()
  await changeButton().click()
}
async function limited(publisherManaged = false) {
  await page
    .getByRole('radio', {
      name: publisherManaged
        ? 'Keep the latest scheduled versions'
        : 'Keep only the latest versions',
    })
    .click()
}
async function submit() {
  await saveButton().click()
}
function preview(count: number, snapshot = 'snapshot') {
  return Response.json(
    { kind: 'preview', count, proposed: 1, snapshot },
    { status: 409 },
  )
}

test('uses the server count, cancels without another request, and restores keyboard focus', async () => {
  fetchMock.mockResolvedValueOnce(preview(7))
  await mount()
  await limited()
  await submit()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull(),
  )
  expect(document.body.textContent).toContain(
    '7 versions will be removed. This cannot be undone.',
  )
  await userEvent.keyboard('{Escape}')
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alertdialog"]')).toBeNull(),
  )
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(saveButton().element()),
  )
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(state.revalidate).not.toHaveBeenCalled()
})

test.each([false, true])(
  'confirmed saves use the exact snapshot, hold focus in the locked confirmation, then settle on the toggle (managed: %s)',
  async (publisherManaged) => {
    const save = pendingResponse()
    fetchMock
      .mockResolvedValueOnce(preview(2))
      .mockImplementationOnce(() => save.promise)
    state.revalidate.mockImplementation(() => mount(1, false, publisherManaged))
    await mount(null, true, publisherManaged)
    await limited(publisherManaged)
    await submit()
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alertdialog"]')).not.toBeNull(),
    )
    const confirmation = document.querySelector('[role="alertdialog"]')!
    expect(confirmation.textContent).toContain(
      publisherManaged
        ? 'Remove older scheduled versions?'
        : 'Remove older versions?',
    )
    expect(confirmation.textContent).toContain(
      publisherManaged
        ? '2 scheduled versions will be removed. All versions people added are kept. This cannot be undone.'
        : '2 versions will be removed. This cannot be undone.',
    )
    const confirm = page
      .getByRole('button', { name: 'Remove versions and save' })
      .element() as HTMLButtonElement
    expect(confirm.getAttribute('data-variant')).toBe('destructive')
    await userEvent.click(confirm)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
      operation: 'save',
      retain_versions: 1,
      snapshot: 'snapshot',
    })
    const buttons = Array.from(confirmation.querySelectorAll('button'))
    expect(
      buttons.map((button) => [
        button.disabled,
        button.getAttribute('aria-disabled'),
      ]),
    ).toEqual(buttons.map(() => [false, 'true']))
    expect(document.activeElement).toBe(confirm)
    expect(
      Array.from(document.querySelectorAll('[role="status"]'))
        .map((node) => node.textContent)
        .filter(Boolean),
    ).toEqual(['Removing versions…'])
    expect(
      Array.from(confirmation.querySelectorAll('[role="status"]'))
        .map((node) => node.textContent)
        .filter(Boolean),
    ).toEqual(['Removing versions…'])
    await userEvent.dblClick(confirm, { force: true })
    expect(document.activeElement).toBe(confirm)
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('{Escape}')
    expect(document.querySelector('[role="alertdialog"]')).toBe(confirmation)
    expect(confirmation.contains(document.activeElement)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await act(async () => save.finish(Response.json({ kind: 'saved' })))
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alertdialog"]')).toBeNull(),
    )
    expect(state.revalidate).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(document.activeElement).toBe(toggle()))
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(editorForm().hidden).toBe(true)
    expect(
      Array.from(document.querySelectorAll('[role="status"]')).filter(
        (node) => node.textContent === 'Saved',
      ),
    ).toEqual([savedStatus()])
    expect(retentionStatus().textContent).toBe('')
  },
)

test('a failed confirmed save explains itself inside the confirmation and keeps focus there', async () => {
  fetchMock
    .mockResolvedValueOnce(preview(2))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  await mount()
  await limited()
  await submit()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull(),
  )
  const confirm = page
    .getByRole('button', { name: 'Remove versions and save' })
    .element() as HTMLButtonElement
  await userEvent.click(confirm)
  const dialog = document.querySelector('[role="alertdialog"]')!
  await vi.waitFor(() =>
    expect(described(confirm)).toBe(copy('vw.retentionFailed')),
  )
  expect(
    dialog.contains(
      document.getElementById(confirm.getAttribute('aria-describedby')!),
    ),
  ).toBe(true)
  expect(
    dialog.querySelector('[data-retention-confirm-status]')?.textContent,
  ).toBe(copy('vw.retentionFailed'))
  expect(dialog.querySelector('[role="alert"]')).toBeNull()
  expect(document.activeElement).toBe(confirm)
  expect(host.textContent).not.toContain(copy('vw.retentionFailed'))
  expect(state.revalidate).not.toHaveBeenCalled()
})

test('zero-removal changes save directly, clearing sends null, and an offline failure keeps the draft beside Save', async () => {
  fetchMock
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ kind: 'saved' }))
  await mount(4)
  await page.getByRole('radio', { name: 'Keep all versions' }).click()
  await submit()
  const save = saveButton().element()
  await vi.waitFor(() => expect(described(save)).toBe(copy('form.offline')))
  expect(document.activeElement).toBe(save)
  expect(host.textContent).not.toContain(copy('vw.retentionFailed'))
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  await submit()
  await vi.waitFor(() => expect(state.revalidate).toHaveBeenCalledTimes(1))
  expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
    operation: 'save',
    retain_versions: null,
  })
})

test.each([
  [401, 'vw.retentionSignedOut'],
  [403, 'vw.retentionForbidden'],
  [404, 'vw.retentionForbidden'],
  [400, 'vw.retentionRejected'],
  [415, 'vw.retentionRejected'],
  [503, 'vw.retentionFailed'],
] as const)(
  'a %s reply is explained beside Save, which takes focus, and the draft stays',
  async (status, key) => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: 'refused' }, { status }),
    )
    await mount(4)
    await countInput().fill('3')
    const input = countInput().element() as HTMLInputElement
    input.focus()
    await userEvent.keyboard('{Enter}')
    const save = saveButton().element()
    await vi.waitFor(() => expect(document.activeElement).toBe(save))
    expect(described(save)).toBe(copy(key))
    expect(retentionStatus().textContent).toBe('')
    expect(input.value).toBe('3')
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(fetchMock).toHaveBeenCalledOnce()
  },
)

test('the editor reads and stacks the fields, then the problem, then the actions', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await mount(4)
  await countInput().fill('3')
  await submit()
  const save = saveButton().element()
  await vi.waitFor(() =>
    expect(described(save)).toBe(copy('vw.retentionFailed')),
  )
  await waitForBrowserLayout()
  expectReadAndStackedInOrder(
    page.getByRole('radiogroup').element(),
    countInput().element(),
    document.getElementById(save.getAttribute('aria-describedby')!)!,
    save,
  )
  expectCentredBeside(cancelButton(), save)
  expect(cancelButton().compareDocumentPosition(save)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  )
})

test.each(['', '0', '-1', '1.5', '1e2', '9007199254740992'])(
  'invalid count %j is reported on Save without a request, then rechecked as it is typed',
  async (value) => {
    await mount()
    await limited()
    await countInput().fill(value)
    expect(host.textContent).not.toContain(copy('vw.retentionInvalid'))
    await submit()
    const input = countInput().element() as HTMLInputElement
    await vi.waitFor(() => expect(document.activeElement).toBe(input))
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(described(input)).toBe(copy('vw.retentionInvalid'))
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(saveButton().element().hasAttribute('disabled')).toBe(false)
    await countInput().fill('3')
    expect(input.hasAttribute('aria-invalid')).toBe(false)
    expect(host.textContent).not.toContain(copy('vw.retentionInvalid'))
    expect(fetchMock).not.toHaveBeenCalled()
  },
)

test.each([false, true])(
  'stale confirmation displays the fresh count before a second confirmation (managed: %s)',
  async (publisherManaged) => {
    fetchMock
      .mockResolvedValueOnce(preview(2))
      .mockResolvedValueOnce(preview(3, 'fresh'))
    await mount(null, true, publisherManaged)
    await limited(publisherManaged)
    await submit()
    await page.getByRole('button', { name: 'Remove versions and save' }).click()
    await vi.waitFor(() =>
      expect(
        document.querySelector('[role="alertdialog"]')?.textContent,
      ).toContain(
        publisherManaged
          ? '3 scheduled versions will be removed. All versions people added are kept. This cannot be undone.'
          : '3 versions will be removed. This cannot be undone.',
      ),
    )
    expect(state.revalidate).not.toHaveBeenCalled()
    expect(
      Array.from(document.querySelectorAll('p:not([role="status"])')).filter(
        (node) => node.textContent?.includes('The history or setting changed.'),
      ),
    ).toHaveLength(1)
    const dialog = document.querySelector('[role="alertdialog"]')!
    const confirm = page
      .getByRole('button', { name: 'Remove versions and save' })
      .element()
    expect(described(confirm)).toBe(copy('vw.retentionChanged'))
    expect(
      dialog.querySelector('[data-retention-confirm-status]')?.textContent,
    ).toBe(copy('vw.retentionChanged'))
    expect(dialog.contains(document.activeElement)).toBe(true)
  },
)

test.each([
  [
    'en',
    'This version was removed by the version retention setting.',
    'Open latest version',
  ],
  [
    'ja',
    'このバージョンは、残すバージョン数の設定によって削除されました。',
    '最新版を開く',
  ],
] as const)(
  'removed page in %s has no sandbox and navigates to latest without obsolete targets',
  async (locale, explanation, latest) => {
    state.locale = locale
    router = createMemoryRouter(
      [
        {
          path: '/a/:id',
          Component: () => (
            <ViewerRoute
              loaderData={{
                kind: 'version-removed',
                user: null,
                latestUrl: '/a/abc123def4',
              }}
            />
          ),
        },
      ],
      { initialEntries: ['/a/abc123def4?version=v1#obsolete'] },
    )
    await act(async () =>
      root.render(
        <LocaleProvider locale={state.locale}>
          <RouterProvider router={router!} />
        </LocaleProvider>,
      ),
    )
    await vi.waitFor(() => expect(host.textContent).toContain(explanation))
    expect(host.querySelector('iframe')).toBeNull()
    const link = page.getByRole('link', { name: latest })
    await link.click()
    await vi.waitFor(() =>
      expect(router!.state.location).toMatchObject({
        pathname: '/a/abc123def4',
        search: '',
        hash: '',
      }),
    )
  },
)

test('Enter in the count field saves a zero-removal setting without confirmation', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ kind: 'saved' }))
  await mount(2)
  await countInput().fill('5')
  ;(countInput().element() as HTMLInputElement).focus()
  await userEvent.keyboard('{Enter}')
  await vi.waitFor(() => expect(state.revalidate).toHaveBeenCalledTimes(1))
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
    operation: 'save',
    retain_versions: 5,
  })
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})

test('revalidation replaces a historical version removed by its owner with the explanation', async () => {
  let removed = false
  function HistoricalVersion() {
    const data = useLoaderData<{ removed: boolean }>()
    return data.removed ? (
      <ViewerRoute
        loaderData={{
          kind: 'version-removed',
          user: null,
          latestUrl: '/a/abc123def4',
        }}
      />
    ) : (
      <RetentionEditor artifactId="abc123def4" retainVersions={null} />
    )
  }
  router = createMemoryRouter(
    [
      {
        id: 'root',
        path: '/a/:id',
        loader: () => ({ removed }),
        Component: HistoricalVersion,
      },
    ],
    { initialEntries: ['/a/abc123def4?version=v1'] },
  )
  state.revalidate.mockImplementation(() => router!.revalidate())
  fetchMock.mockResolvedValueOnce(preview(1)).mockImplementationOnce(() => {
    removed = true
    return Promise.resolve(Response.json({ kind: 'saved' }))
  })
  await act(async () =>
    root.render(
      <LocaleProvider locale={state.locale}>
        <RouterProvider router={router!} />
      </LocaleProvider>,
    ),
  )
  await changeButton().click()
  await limited()
  await submit()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull(),
  )
  await page.getByRole('button', { name: 'Remove versions and save' }).click()
  await vi.waitFor(() =>
    expect(host.textContent).toContain(
      'This version was removed by the version retention setting',
    ),
  )
  expect(host.querySelector('iframe')).toBeNull()
  expect(router.state.location.search).toBe('?version=v1')
})

test.each([1, 2])(
  'Japanese confirmation counts old versions unambiguously for %s',
  async (count) => {
    state.locale = 'ja'
    fetchMock.mockResolvedValueOnce(preview(count))
    await mount(3)
    await page.getByRole('spinbutton', { name: '残すバージョン数' }).fill('1')
    await page
      .getByRole('button', {
        name: '残すバージョン数の設定を保存',
        exact: true,
      })
      .click()
    await vi.waitFor(() =>
      expect(
        document.querySelector('[role="alertdialog"]')?.textContent,
      ).toContain(
        `古いバージョンを ${count} 件削除します。この操作は取り消せません。`,
      ),
    )
  },
)

test('owner history entry has visible text and a chevron before hover and opens settings by keyboard', async () => {
  const openHistory = vi.fn()
  await act(async () =>
    root.render(
      <LocaleProvider locale={state.locale}>
        <VersionWidget
          versions={[]}
          retention={{ limit: null, editable: true }}
          canViewHistory
          onOpenHistory={openHistory}
        />
      </LocaleProvider>,
    ),
  )
  await page
    .getByRole('button', { name: 'Version status: v-', exact: true })
    .click()
  const entry = page.getByRole('button', {
    name: 'Open history and version settings',
  })
  const button = entry.element() as HTMLButtonElement
  expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  expect(button.classList.contains('text-foreground')).toBe(true)
  button.focus()
  await userEvent.keyboard('{Enter}')
  expect(openHistory).toHaveBeenCalledOnce()
})

test('untouched settings follow loader changes without replacing focused controls', async () => {
  await mount(2)
  const input = host.querySelector<HTMLInputElement>('input[type="number"]')!
  input.focus()
  await mount(5)
  expect(host.querySelector('input[type="number"]')).toBe(input)
  expect(input.value).toBe('5')
  expect(document.activeElement).toBe(input)
  const change = changeButton().element() as HTMLButtonElement
  change.focus()
  await mount(null)
  expect(host.querySelector('input[type="number"]')).toBeNull()
  expect(
    page
      .getByRole('radio', { name: 'Keep all versions' })
      .element()
      .getAttribute('aria-checked'),
  ).toBe('true')
  expect(document.activeElement).toBe(change)
  await mount(3)
  expect(
    host.querySelector<HTMLInputElement>('input[type="number"]')?.value,
  ).toBe('3')
  expect(document.activeElement).toBe(change)
  expect(fetchMock).not.toHaveBeenCalled()
})

test.each(['7', ''])(
  'loader updates preserve an edited draft %j',
  async (value) => {
    await mount(2)
    await page
      .getByRole('spinbutton', { name: 'Number of versions to keep' })
      .fill(value)
    const input = host.querySelector<HTMLInputElement>('input[type="number"]')!
    await mount(null)
    expect(input.value).toBe(value)
    expect(document.activeElement).toBe(input)
    expect(fetchMock).not.toHaveBeenCalled()
  },
)

test('failed submissions retain their edited value through refresh and retry, then follow the loader after success', async () => {
  fetchMock
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ kind: 'saved' }))
  await mount(3)
  await countInput().fill('2')
  await submit()
  await vi.waitFor(() =>
    expect(host.textContent).toContain(copy('form.offline')),
  )
  await mount(5)
  expect(
    host.querySelector<HTMLInputElement>('input[type="number"]')?.value,
  ).toBe('2')
  expect(host.textContent).toContain(copy('form.offline'))
  state.revalidate.mockImplementation(() => mount(2, false))
  await submit()
  await vi.waitFor(() => expect(state.revalidate).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(savedStatus().textContent).toBe('Saved'))
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(host.textContent).not.toContain(copy('form.offline'))
  expect(JSON.parse(fetchMock.mock.calls[1]![1].body).retain_versions).toBe(2)
  await mount(6, false)
  expect(
    host.querySelector<HTMLInputElement>('input[type="number"]')?.value,
  ).toBe('6')
})

test.each([
  ['en', null, 'Keeping all versions', 'Change', 'Saved'],
  ['en', 4, 'Keeping the latest 4 versions', 'Change', 'Saved'],
  ['ja', null, 'すべてのバージョンを残しています', '変更', '保存しました'],
  ['ja', 4, '最新 4 件のバージョンを残しています', '変更', '保存しました'],
] as const)(
  'compact %s summary for %s expands by keyboard under one name and announces a save once',
  async (locale, setting, summary, visibleLabel, savedLabel) => {
    state.locale = locale
    await mount(setting, false)
    const change = changeButton()
    const button = change.element() as HTMLButtonElement
    expect(host.textContent).toContain(summary)
    expect(button.textContent).toBe(visibleLabel)
    await expect.element(change).toHaveAccessibleDescription(summary)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(editorForm().getBoundingClientRect().height).toBe(0)
    expect(editorForm().hidden).toBe(true)
    button.focus()
    await userEvent.keyboard('{Enter}')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.textContent).toBe(visibleLabel)
    await userEvent.keyboard('{Enter}')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(editorForm().hidden).toBe(true)
    await userEvent.keyboard('{Enter}')
    expect(editorForm().hidden).toBe(false)
    const save = saveButton().element() as HTMLButtonElement
    expect(save.disabled).toBe(false)
    save.focus()
    await userEvent.keyboard('{Enter}')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button)
    expect(retentionStatus().textContent).toBe('')
    expect(fetchMock).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')
    const radioName =
      locale === 'en'
        ? 'Keep only the latest versions'
        : '最新のバージョンだけを残す'
    await page.getByRole('radio', { name: radioName }).click()
    const input = page.getByRole('spinbutton')
    await input.fill('5')
    fetchMock.mockResolvedValueOnce(Response.json({ kind: 'saved' }))
    state.revalidate.mockImplementation(() => mount(5, false))
    ;(saveButton().element() as HTMLButtonElement).focus()
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => expect(savedStatus().textContent).toBe(savedLabel))
    expect(document.activeElement).toBe(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(
      Array.from(document.querySelectorAll('[role="status"]')).filter(
        (node) => node.textContent === savedLabel,
      ),
    ).toHaveLength(1)
    await userEvent.keyboard('{Enter}')
    expect(retentionStatus().textContent).toBe('')
    expect(savedStatus().textContent).toBe('')
    expect((input.element() as HTMLInputElement).value).toBe('5')
    expect(fetchMock).toHaveBeenCalledOnce()
  },
)

test.each([390, 1280])(
  'history is visible before expanding settings at %s pixels',
  async (width) => {
    await page.viewport(width, 600)
    await mount(24, false)
    const change = changeButton().element()
    const row = host.querySelector('li')!
    const summary = change.parentElement!
    expect(summary.getBoundingClientRect().height).toBe(
      change.getBoundingClientRect().height,
    )
    expect(row.getBoundingClientRect().bottom).toBeLessThan(600)
    expect(host.querySelector('form')!.getBoundingClientRect().height).toBe(0)
    await changeButton().click()
    expect(
      host.querySelector('form')!.getBoundingClientRect().height,
    ).toBeGreaterThan(0)
    await changeButton().click()
    expect(host.querySelector('form')!.getBoundingClientRect().height).toBe(0)
    expect(row.getBoundingClientRect().bottom).toBeLessThan(600)
  },
)

test.each(['failed', 'changed'] as const)(
  'editing the count or mode clears the previous %s error',
  async (kind) => {
    const message = copy(
      kind === 'failed' ? 'vw.retentionFailed' : 'vw.retentionChanged',
    )
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        kind === 'failed' ? new Response(null, { status: 503 }) : preview(0),
      ),
    )
    await mount(4)
    const input = countInput()
    await input.fill('3')
    await submit()
    await vi.waitFor(() => expect(host.textContent).toContain(message))
    await input.fill('2')
    expect(host.textContent).not.toContain(message)
    expect(retentionStatus().textContent).toBe('')
    expect(saveButton().element().hasAttribute('aria-describedby')).toBe(false)
    await submit()
    await vi.waitFor(() => expect(host.textContent).toContain(message))
    await page.getByRole('radio', { name: 'Keep all versions' }).click()
    expect(host.textContent).not.toContain(message)
    expect(retentionStatus().textContent).toBe('')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  },
)

test('Escape closes the open editor before the history and keeps the draft, while Cancel discards it', async () => {
  const onOpenChange = vi.fn()
  await mountPanel(4, onOpenChange)
  await countInput().fill('2')
  ;(countInput().element() as HTMLInputElement).focus()
  await userEvent.keyboard('{Escape}')
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(toggle())
  expect(onOpenChange).not.toHaveBeenCalled()
  await userEvent.keyboard('{Enter}')
  expect((countInput().element() as HTMLInputElement).value).toBe('2')
  await userEvent.click(cancelButton())
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(toggle())
  await userEvent.keyboard('{Enter}')
  expect((countInput().element() as HTMLInputElement).value).toBe('4')
  await userEvent.keyboard('{Escape}')
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(onOpenChange).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(fetchMock).not.toHaveBeenCalled()
})

test('while saving, the history and editor stay open and every control is locked without native disabling', async () => {
  const onOpenChange = vi.fn()
  const save = pendingResponse()
  fetchMock.mockImplementationOnce(() => save.promise)
  await mountPanel(4, onOpenChange)
  await countInput().fill('3')
  await submit()
  const saveElement = document.querySelector<HTMLButtonElement>(
    '[data-retention-save]',
  )!
  await vi.waitFor(() =>
    expect(saveElement.getAttribute('aria-disabled')).toBe('true'),
  )
  const input = host.ownerDocument.querySelector<HTMLInputElement>(
    'input[type="number"]',
  )!
  const radios = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  )
  const close = page
    .getByRole('button', { name: copy('common.close'), exact: true })
    .element() as HTMLButtonElement
  const buttons = [saveElement, cancelButton(), toggle(), close]
  expect(input.readOnly).toBe(true)
  expect(radios.map((radio) => radio.getAttribute('aria-disabled'))).toEqual([
    'true',
    'true',
  ])
  expect(
    radios.map((radio) => getComputedStyle(radio.closest('label')!).opacity),
  ).toEqual(['0.5', '0.5'])
  expect(buttons.map((button) => button.getAttribute('aria-disabled'))).toEqual(
    ['true', 'true', 'true', 'true'],
  )
  expect(
    [...buttons, ...radios, input].filter(
      (control) => (control as HTMLButtonElement).disabled,
    ),
  ).toEqual([])
  expect(document.activeElement).toBe(saveElement)
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Escape}')
  for (const button of [close, cancelButton(), toggle(), radios[0]!])
    button.click()
  input.focus()
  await userEvent.keyboard('9')
  expect(input.value).toBe('3')
  expect(radios[1]!.getAttribute('aria-checked')).toBe('true')
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(fetchMock).toHaveBeenCalledOnce()
  await act(async () => save.finish(Response.json({ kind: 'saved' })))
  await vi.waitFor(() => expect(savedStatus().textContent).toBe('Saved'))
  expect(document.activeElement).toBe(toggle())
  expect(close.hasAttribute('aria-disabled')).toBe(false)
})

test('arrow keys move the selection with focus', async () => {
  await mount(4)
  const all = page
    .getByRole('radio', { name: 'Keep all versions' })
    .element() as HTMLButtonElement
  const latest = page
    .getByRole('radio', { name: 'Keep only the latest versions' })
    .element() as HTMLButtonElement
  latest.focus()
  await userEvent.keyboard('{ArrowUp}')
  await vi.waitFor(() => expect(all.getAttribute('aria-checked')).toBe('true'))
  expect(document.activeElement).toBe(all)
  expect(host.querySelector('input[type="number"]')).toBeNull()
  await userEvent.keyboard('{ArrowDown}')
  await vi.waitFor(() =>
    expect(latest.getAttribute('aria-checked')).toBe('true'),
  )
  expect(document.activeElement).toBe(latest)
  expect((countInput().element() as HTMLInputElement).value).toBe('4')
  expect(fetchMock).not.toHaveBeenCalled()
})

test.each(['rejects', 'throws'] as const)(
  'a refresh that %s after a successful save still reports Saved',
  async (failure) => {
    fetchMock.mockResolvedValueOnce(Response.json({ kind: 'saved' }))
    state.revalidate.mockImplementationOnce(() => {
      if (failure === 'throws') throw new Error('loader failed')
      return Promise.reject(new Error('loader failed'))
    })
    await mount(4)
    await countInput().fill('3')
    await submit()
    await vi.waitFor(() => expect(savedStatus().textContent).toBe('Saved'))
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle())
    expect(host.textContent).not.toContain(copy('vw.retentionFailed'))
    expect(host.textContent).not.toContain(copy('form.offline'))
    expect(state.revalidate).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()
  },
)

test.each([
  ['en', 1, 'single'],
  ['en', 2, 'single'],
  ['ja', 1, 'single'],
  ['ja', 2, 'single'],
  ['ja', 1, 'static_site'],
] as const)(
  'managed %s editor wraps protection on mobile and confirms %s scheduled removals (%s)',
  async (locale, count, replaceMode) => {
    state.locale = locale
    await page.viewport(390, count === 1 ? 600 : 844)
    await act(async () =>
      root.render(
        <LocaleProvider locale={state.locale}>
          <HistoryPanel
            open
            onOpenChange={() => {}}
            artifactId="abc123def4"
            canChangeRetention
            canReplaceFile
            replaceMode={replaceMode}
            onSubmit={() => {}}
            retainVersions={2}
            publisherManaged
            versions={[
              {
                id: 'v1',
                ordinal: 1,
                createdAt: '2026-05-29T00:00:00.000Z',
                sizeBytes: 10,
                isCurrent: true,
              },
            ]}
          />
        </LocaleProvider>,
      ),
    )
    await expect.element(changeButton()).toBeVisible()
    expect(
      page.getByRole('link', { name: /v1/ }).element().getBoundingClientRect()
        .height,
    ).toBeGreaterThan(0)
    await changeButton().click()
    await waitForBrowserLayout()
    // Observe before any field/click helper can scroll the save action into view.
    const panel = document.querySelector('[data-slot="sheet-content"]')!
    const save = saveButton().element() as HTMLButtonElement
    expect(panel.contains(save)).toBe(true)
    // Measure every clipping ancestor before any interaction can scroll the
    // initial action into view.
    const expectUnclipped = (element: Element) => {
      const bounds = element.getBoundingClientRect()
      expect(bounds.width).toBeGreaterThan(0)
      expect(bounds.height).toBeGreaterThan(0)
      expect(bounds.top).toBeGreaterThanOrEqual(0)
      expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight)
      for (
        let ancestor = element.parentElement;
        ancestor;
        ancestor = ancestor.parentElement
      ) {
        if (
          /(auto|scroll|hidden|clip)/.test(getComputedStyle(ancestor).overflowY)
        ) {
          const clip = ancestor.getBoundingClientRect()
          expect(
            bounds.top,
            'action above clipping ancestor',
          ).toBeGreaterThanOrEqual(clip.top)
          // scrollTop snaps to whole pixels, so an action that opening the
          // editor scrolls to the bottom edge can end a fraction past it.
          expect(
            bounds.bottom,
            'action below clipping ancestor',
          ).toBeLessThanOrEqual(clip.bottom + 0.5)
        }
      }
    }
    expectUnclipped(save)
    await expect
      .element(
        page.getByRole('button', {
          name: new RegExp(bindTestI18n(locale).t('history.dropTitle')),
        }),
      )
      .toBeVisible()
    if (replaceMode === 'static_site') {
      await expect
        .element(
          page.getByRole('button', {
            name: bindTestI18n(locale).t('upload.pick.folder'),
            exact: true,
          }),
        )
        .toBeVisible()
    }
    const scroller = save.closest('form')!.parentElement!
    // Use native keyboard scrolling, rather than assigning scrollTop.
    scroller.tabIndex = -1
    scroller.focus()
    await userEvent.keyboard('{End}')
    await vi.waitFor(() =>
      expect(scroller.scrollTop).toBeGreaterThanOrEqual(
        scroller.scrollHeight - scroller.clientHeight - 1,
      ),
    )
    expectUnclipped(page.getByRole('spinbutton').element())
    await expect
      .element(page.getByRole('radiogroup'))
      .toHaveAccessibleDescription(
        bindTestI18n(locale).t('vw.retentionManagedProtection'),
      )
    const protection =
      locale === 'en'
        ? 'All versions people added are kept'
        : '人が追加したバージョンはすべて残します'
    expect(panel.textContent).toContain(protection)
    const input = page.getByRole('spinbutton')
    await input.fill('1')
    await waitForBrowserLayout()
    ;(input.element() as HTMLInputElement).focus()
    await userEvent.keyboard('{Tab}{Tab}')
    expect(document.activeElement).toBe(save)
    await vi.waitFor(() => {
      expectUnclipped(save)
      const bounds = save.getBoundingClientRect()
      expect(
        save.contains(
          document.elementFromPoint(
            bounds.left + bounds.width / 2,
            bounds.top + bounds.height / 2,
          ),
        ),
      ).toBe(true)
    })
    fetchMock.mockResolvedValueOnce(preview(count))
    await withReproHeldPortMessages('react-scheduler', async () => {
      await userEvent.keyboard('{Enter}')
      await vi.waitFor(() =>
        expect(document.querySelector('[role="alertdialog"]')).not.toBeNull(),
      )
    })
    const dialog = document.querySelector('[role="alertdialog"]')!
    // Escape reaches the dialog only once it renders as the top layer, which
    // lets it take pointer events over the sheet, and the effects of that
    // render have run; until then the sheet's own Escape handler swallows it.
    await vi.waitFor(() =>
      expect((dialog as HTMLElement).style.pointerEvents).toBe('auto'),
    )
    await waitForBrowserLayout()
    expect(dialog.textContent).toContain(
      locale === 'en'
        ? 'Remove older scheduled versions?'
        : '定期更新の古いバージョンを削除しますか？',
    )
    expect(dialog.textContent).toContain(
      locale === 'en'
        ? `${count} scheduled ${count === 1 ? 'version' : 'versions'} will be removed. All versions people added are kept. This cannot be undone.`
        : `定期更新の古いバージョンを ${count} 件削除します。人が追加したバージョンはすべて残します。この操作は取り消せません。`,
    )
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({
      retain_versions: 1,
    })
    await userEvent.keyboard('{Escape}')
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alertdialog"]')).toBeNull(),
    )
    await vi.waitFor(() => expect(document.activeElement).toBe(save))
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() =>
      expect(described(save)).toBe(
        bindTestI18n(locale).t('vw.retentionFailed'),
      ),
    )
    expect(document.activeElement).toBe(save)
    // Feedback must be visible from Save, before scrolling to the history.
    expectUnclipped(save)
    expectUnclipped(
      document.getElementById(save.getAttribute('aria-describedby')!)!,
    )
    scroller.focus()
    await userEvent.keyboard('{End}')
    await vi.waitFor(() => {
      expectUnclipped(page.getByRole('link', { name: /v1/ }).element())
    })
    expect(host.scrollWidth).toBeLessThanOrEqual(
      document.documentElement.clientWidth,
    )
  },
)

test.each(['en', 'ja'] as const)(
  'managed %s version menu withholds retention from nonmanagers',
  async (locale) => {
    state.locale = locale
    for (const publisherManaged of [false, true]) {
      await act(async () =>
        root.render(
          <LocaleProvider locale={state.locale}>
            <VersionWidget
              key={String(publisherManaged)}
              versions={[
                {
                  id: 'v1',
                  ordinal: 1,
                  createdAt: '2026-05-29T00:00:00.000Z',
                  sizeBytes: 10,
                  isCurrent: true,
                },
              ]}
              onOpenHistory={() => {}}
              retention={{ limit: 1, editable: false }}
            />
          </LocaleProvider>,
        ),
      )
      await waitForBrowserLayout()
      await page
        .getByRole('button', {
          name: locale === 'en' ? 'Version status: v1' : 'バージョンの状態: v1',
          exact: true,
        })
        .click()
      await vi.waitFor(() => expect(host.querySelector('h2')).not.toBeNull())
      expect(
        host.textContent?.includes(
          locale === 'en'
            ? 'All versions people added are kept.'
            : '人が追加したバージョンはすべて残します。',
        ),
      ).toBe(false)
      expect(host.textContent).toContain('v1')
      expect(host.textContent).not.toContain(
        locale === 'en' ? 'Keeping' : '残しています',
      )
    }
  },
)

function versionRows(count: number, scheduled = (_index: number) => false) {
  return Array.from({ length: count }, (_, index) => ({
    id: `v${count - index}`,
    ordinal: count - index,
    createdAt: '2026-05-29T00:00:00.000Z',
    sizeBytes: 10,
    isCurrent: index === 0,
    scheduledUpdate: scheduled(index),
  }))
}

test.each([
  [false, versionRows(3), 3],
  [true, versionRows(5, (index) => index % 2 === 0), 3],
  [false, [], 1],
] as const)(
  'keeping only the latest versions starts from the versions the limit counts, so saving it removes nothing (managed: %s)',
  async (publisherManaged, rows, expected) => {
    fetchMock.mockResolvedValueOnce(Response.json({ kind: 'saved' }))
    await mount(null, true, publisherManaged, [...rows])
    await limited(publisherManaged)
    const input = page.getByRole('spinbutton').element() as HTMLInputElement
    expect(input.value).toBe(String(expected))
    await submit()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      operation: 'save',
      retain_versions: expected,
    })
  },
)

test.each(['toggle', 'Escape'] as const)(
  'closing with %s keeps the draft and drops the stale server error, while Cancel discards the draft',
  async (how) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await mountPanel(4, vi.fn())
    await countInput().fill('3')
    await submit()
    await vi.waitFor(() =>
      expect(described(saveButton().element())).toBe(
        copy('vw.retentionFailed'),
      ),
    )
    if (how === 'toggle') await userEvent.click(toggle())
    else await userEvent.keyboard('{Escape}')
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle())
    await userEvent.keyboard('{Enter}')
    expect((countInput().element() as HTMLInputElement).value).toBe('3')
    expect(document.body.textContent).not.toContain(copy('vw.retentionFailed'))
    expect(saveButton().element().hasAttribute('aria-describedby')).toBe(false)
    expect(retentionStatus().textContent).toBe('')
    await userEvent.click(cancelButton())
    await userEvent.keyboard('{Enter}')
    expect((countInput().element() as HTMLInputElement).value).toBe('4')
    expect(fetchMock).toHaveBeenCalledOnce()
  },
)

test('at phone width the editor and confirmation actions are at least 44 pixels tall', async () => {
  await page.viewport(390, 800)
  fetchMock.mockResolvedValueOnce(preview(2))
  await mount(4)
  await waitForBrowserLayout()
  for (const button of [cancelButton(), saveButton().element()])
    expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
  await countInput().fill('2')
  await submit()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull(),
  )
  const dialog = document.querySelector('[role="alertdialog"]')!
  await Promise.all(
    dialog
      .getAnimations({ subtree: true })
      .map((animation) => animation.finished),
  )
  const buttons = Array.from(dialog.querySelectorAll('button'))
  expect(buttons).toHaveLength(2)
  for (const button of buttons)
    expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
})

test('Save is the primary action once the setting changes, and Saved shows beside the summary until the editor opens again', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ kind: 'saved' }))
  state.revalidate.mockImplementation(() => mount(3, false))
  await mount(4)
  expect(saveButton().element().getAttribute('data-variant')).toBe('outline')
  await countInput().fill('3')
  expect(saveButton().element().getAttribute('data-variant')).toBe('default')
  await countInput().fill('4')
  expect(saveButton().element().getAttribute('data-variant')).toBe('outline')
  await page.getByRole('radio', { name: 'Keep all versions' }).click()
  expect(saveButton().element().getAttribute('data-variant')).toBe('default')
  await limited()
  await countInput().fill('3')
  await submit()
  await vi.waitFor(() => expect(savedStatus().textContent).toBe('Saved'))
  const summary = document.getElementById(
    toggle().getAttribute('aria-describedby')!,
  )!
  const row = summary.parentElement!
  expect(row.contains(savedStatus())).toBe(true)
  const saved = savedStatus().getBoundingClientRect()
  const rowBox = row.getBoundingClientRect()
  expect(saved.width).toBeGreaterThan(0)
  expect(saved.top).toBeGreaterThanOrEqual(rowBox.top)
  expect(saved.bottom).toBeLessThanOrEqual(rowBox.bottom)
  expect(saved.left).toBeGreaterThanOrEqual(
    summary.getBoundingClientRect().right,
  )
  expect(saved.right).toBeLessThanOrEqual(toggle().getBoundingClientRect().left)
  expect(retentionStatus().textContent).toBe('')
  await userEvent.click(toggle())
  expect(savedStatus().textContent).toBe('')
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
})
