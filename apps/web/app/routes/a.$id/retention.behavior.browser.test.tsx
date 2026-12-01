import { LocaleProvider } from '~/hooks/use-t'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router'
import { VersionWidget } from './+components/version-widget'
import { HistoryPanel, HistoryPanelBody } from './+components/history-panel'
import { bindI18n as bindTestI18n } from '~/lib/i18n'
import { RetentionEditor } from './+components/retention-editor'
import ViewerRoute from './+viewer'
import { waitForBrowserLayout } from '~/test/browser-layout'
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
function saveButton() {
  return page.getByRole('button', {
    name: bindTestI18n(state.locale).t('vw.retentionSave'),
    exact: true,
  })
}
function changeButton(expanded = false) {
  return page.getByRole('button', {
    name: bindTestI18n(state.locale).t(
      expanded ? 'common.close' : 'vw.retentionChange',
    ),
    exact: true,
  })
}
async function mount(
  retainVersions: number | null = null,
  expand = true,
  publisherManaged = false,
) {
  await act(async () =>
    root.render(
      <LocaleProvider locale={state.locale}>
        <HistoryPanelBody
          artifactId="abc123def4"
          canChangeRetention
          retainVersions={retainVersions}
          publisherManaged={publisherManaged}
          versions={[
            {
              id: 'v1',
              ordinal: 1,
              createdAt: '2026-05-29T00:00:00.000Z',
              sizeBytes: 1024,
              isCurrent: true,
            },
          ]}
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
  'confirmed saves use the exact snapshot, disable duplicate actions and refresh history (managed: %s)',
  async (publisherManaged) => {
    let finish: (value: Response) => void = () => {
      throw new Error('save not started')
    }
    fetchMock.mockResolvedValueOnce(preview(2)).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve
        }),
    )
    state.revalidate.mockImplementation(() => mount(1, true, publisherManaged))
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
    await page.getByRole('button', { name: 'Remove versions and save' }).click()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
      operation: 'save',
      retain_versions: 1,
      snapshot: 'snapshot',
    })
    expect(
      page
        .getByRole('button', { name: 'Remove versions and save' })
        .element()
        .getAttribute('data-variant'),
    ).toBe('destructive')
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(
      Array.from(dialog.querySelectorAll('button')).every(
        (button) => button.disabled,
      ),
    ).toBe(true)
    expect(document.body.textContent?.match(/Saving…/g)).toHaveLength(1)
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe('Saving…')
    await act(async () => finish(Response.json({ kind: 'saved' })))
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alertdialog"]')).toBeNull(),
    )
    expect(state.revalidate).toHaveBeenCalledTimes(1)
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(changeButton(true).element()),
    )
    expect(document.activeElement?.isConnected).toBe(true)
  },
)

test('zero-removal changes save directly, clearing sends null, and failures retain the draft for retry', async () => {
  fetchMock
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ kind: 'saved' }))
  await mount(4)
  await page.getByRole('radio', { name: 'Keep all versions' }).click()
  await submit()
  await vi.waitFor(() =>
    expect(host.textContent).toContain('Could not save. Please try again.'),
  )
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  await submit()
  await vi.waitFor(() => expect(state.revalidate).toHaveBeenCalledTimes(1))
  expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
    operation: 'save',
    retain_versions: null,
  })
})

test.each(['', '0', '-1', '1.5', '9007199254740992'])(
  'invalid count %s cannot save',
  async (value) => {
    await mount()
    await limited()
    await page
      .getByRole('spinbutton', { name: 'Number of versions to keep' })
      .fill(value)
    await expect.element(saveButton()).toBeDisabled()
    expect(host.textContent).toContain('Enter a whole number of at least 1.')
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
      document.body.textContent?.match(/The history or setting changed\./g),
    ).toHaveLength(1)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'The history or setting changed.',
    )
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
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

test('edits a valid count and saves zero-removal settings without confirmation', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ kind: 'saved' }))
  await mount(2)
  await page
    .getByRole('spinbutton', { name: 'Number of versions to keep' })
    .fill('5')
  const save = saveButton().element() as HTMLButtonElement
  save.focus()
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
      .getByRole('button', { name: 'バージョン数の設定を保存', exact: true })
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
  const change = changeButton(true).element() as HTMLButtonElement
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
  await page
    .getByRole('spinbutton', { name: 'Number of versions to keep' })
    .fill('2')
  await submit()
  await vi.waitFor(() =>
    expect(host.textContent).toContain('Could not save. Please try again.'),
  )
  await mount(5)
  expect(
    host.querySelector<HTMLInputElement>('input[type="number"]')?.value,
  ).toBe('2')
  expect(host.textContent).toContain('Could not save. Please try again.')
  state.revalidate.mockImplementation(() => mount(2))
  await submit()
  await vi.waitFor(() => expect(state.revalidate).toHaveBeenCalledOnce())
  await vi.waitFor(() =>
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Saved'),
  )
  expect((saveButton().element() as HTMLButtonElement).disabled).toBe(true)
  expect(JSON.parse(fetchMock.mock.calls[1]![1].body).retain_versions).toBe(2)
  await mount(6)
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
  'compact %s summary for %s expands by keyboard and announces a save once',
  async (locale, setting, summary, changeLabel, savedLabel) => {
    state.locale = locale
    await mount(setting, false)
    const change = page.getByRole('button', { name: changeLabel, exact: true })
    expect(host.textContent).toContain(summary)
    expect(change.element().getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('form')!.getBoundingClientRect().height).toBe(0)
    expect(host.querySelector('form')!.hidden).toBe(true)
    const toggle = change.element() as HTMLButtonElement
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe(bindTestI18n(locale).t('common.close'))
    await userEvent.keyboard('{Enter}')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toBe(changeLabel)
    expect(host.querySelector('form')!.hidden).toBe(true)
    await userEvent.keyboard('{Enter}')
    expect(host.querySelector('form')!.hidden).toBe(false)
    const save = saveButton().element() as HTMLButtonElement
    expect(save.disabled).toBe(true)
    const radioName =
      locale === 'en'
        ? 'Keep only the latest versions'
        : '最新のバージョンだけを残す'
    await page.getByRole('radio', { name: radioName }).click()
    const input = page.getByRole('spinbutton')
    await input.fill('5')
    expect(save.disabled).toBe(false)
    if (setting !== null) {
      await input.fill(String(setting))
      expect(save.disabled).toBe(true)
      await input.fill('5')
    }
    fetchMock.mockResolvedValueOnce(Response.json({ kind: 'saved' }))
    state.revalidate.mockImplementation(() => mount(5))
    save.focus()
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() =>
      expect(host.querySelector('[role="status"]')?.textContent).toBe(
        savedLabel,
      ),
    )
    expect(save.disabled).toBe(true)
    expect(
      Array.from(host.querySelectorAll('[role="status"]')).filter(
        (node) => node.textContent === savedLabel,
      ),
    ).toHaveLength(1)
    await input.fill('6')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('')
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
    await page.getByRole('button', { name: 'Change', exact: true }).click()
    expect(
      host.querySelector('form')!.getBoundingClientRect().height,
    ).toBeGreaterThan(0)
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    expect(host.querySelector('form')!.getBoundingClientRect().height).toBe(0)
    expect(row.getBoundingClientRect().bottom).toBeLessThan(600)
  },
)

test.each(['failed', 'changed'] as const)(
  'editing the count or mode clears the previous %s error',
  async (kind) => {
    const message =
      kind === 'failed'
        ? 'Could not save. Please try again.'
        : 'The history or setting changed.'
    if (kind === 'failed') fetchMock.mockRejectedValue(new Error('offline'))
    else fetchMock.mockImplementation(() => Promise.resolve(preview(0)))
    await mount(4)
    const input = page.getByRole('spinbutton', {
      name: 'Number of versions to keep',
    })
    await input.fill('3')
    await submit()
    await vi.waitFor(() => expect(host.textContent).toContain(message))
    await input.fill('2')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('')
    await submit()
    await vi.waitFor(() => expect(host.textContent).toContain(message))
    await page.getByRole('radio', { name: 'Keep all versions' }).click()
    expect(host.querySelector('[role="status"]')?.textContent).toBe('')
    expect(fetchMock).toHaveBeenCalledTimes(2)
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
    await expect
      .element(
        page.getByRole('button', {
          name: locale === 'en' ? 'Change' : '変更',
          exact: true,
        }),
      )
      .toBeVisible()
    expect(
      page.getByRole('link', { name: /v1/ }).element().getBoundingClientRect()
        .height,
    ).toBeGreaterThan(0)
    await page
      .getByRole('button', {
        name: locale === 'en' ? 'Change' : '変更',
        exact: true,
      })
      .click()
    await waitForBrowserLayout()
    // Observe before any field/click helper can scroll the save action into view.
    const panel = document.querySelector('[data-slot="sheet-content"]')!
    const save = saveButton().element() as HTMLButtonElement
    expect(panel.contains(save)).toBe(true)
    // Disabled buttons intentionally ignore pointer hits; measure every clipping
    // ancestor before any interaction can scroll the initial action into view.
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
          expect(
            bounds.bottom,
            'action below clipping ancestor',
          ).toBeLessThanOrEqual(clip.bottom)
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
    scroller.focus()
    await userEvent.keyboard('{Home}')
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
    await page
      .getByRole('button', {
        name:
          locale === 'en' ? 'Save version setting' : 'バージョン数の設定を保存',
        exact: true,
      })
      .click()
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alertdialog"]')).not.toBeNull(),
    )
    const dialog = document.querySelector('[role="alertdialog"]')!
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
    const status = panel.querySelector('[role="status"]')!
    await vi.waitFor(() =>
      expect(status.textContent).toContain(
        locale === 'en'
          ? 'Could not save. Please try again.'
          : bindTestI18n(locale).t('vw.retentionFailed'),
      ),
    )
    // Feedback must be visible from Save, before scrolling to the history.
    expectUnclipped(save)
    expectUnclipped(status)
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
