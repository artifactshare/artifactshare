import { Window } from 'happy-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { LocaleProvider } from '~/hooks/use-t'
import { RetentionEditor } from './retention-editor'

// Keep this guard scoped to the editor: the full history panel also imports
// upload helpers whose product constants legitimately use the contract.
// Throw even when a prior build has left the contract package available.
vi.mock('@artifactshare/contract', () => {
  throw new Error(
    'Browser retention editor must not load the contract at runtime',
  )
})

vi.mock('react-router', () => ({
  useRevalidator: () => ({ revalidate: vi.fn() }),
}))

test.each([
  ['en', null, 'Keeping all versions'],
  ['en', 1, 'Keeping only the latest version'],
  ['en', 2, 'Keeping the latest 2 versions'],
  ['ja', null, 'すべてのバージョンを残しています'],
  ['ja', 1, '最新版だけを残しています'],
  ['ja', 2, '最新 2 件のバージョンを残しています'],
] as const)(
  'renders %s setting %s without a runtime contract dependency',
  (locale, retainVersions, summary) => {
    const doc = new Window().document
    doc.body.innerHTML = renderToStaticMarkup(
      <LocaleProvider locale={locale}>
        <RetentionEditor artifactId="s1" retainVersions={retainVersions} />
      </LocaleProvider>,
    )

    expect(doc.body.textContent).toContain(summary)
    // The retention form starts closed behind its own disclosure control.
    const toggle = doc.querySelector('button[aria-expanded][aria-controls]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const form = doc.getElementById(toggle.getAttribute('aria-controls')!)
    expect(form?.hasAttribute('hidden')).toBe(true)
  },
)

test.each(['en', 'ja'] as const)(
  'managed %s editor explains protection even when unlimited',
  (locale) => {
    for (const retainVersions of [null, 1, 2]) {
      const html = renderToStaticMarkup(
        <LocaleProvider locale={locale}>
          <RetentionEditor
            artifactId="s1"
            retainVersions={retainVersions}
            publisherManaged
          />
        </LocaleProvider>,
      )
      expect(html).toContain(
        locale === 'en'
          ? 'All versions people added are kept'
          : '人が追加したバージョンはすべて残します',
      )
      expect(html).toContain(
        locale === 'en'
          ? 'Keep the latest scheduled versions'
          : '最新の定期更新のバージョンを残す',
      )
      if (retainVersions !== null)
        expect(html).toContain(
          locale === 'en'
            ? retainVersions === 1
              ? 'Keeping the latest scheduled version.'
              : 'Keeping the latest 2 scheduled versions.'
            : `最新 ${retainVersions} 件の定期更新のバージョン`,
        )
    }
    const unmanaged = renderToStaticMarkup(
      <LocaleProvider locale={locale}>
        <RetentionEditor artifactId="s1" retainVersions={1} />
      </LocaleProvider>,
    )
    expect(unmanaged).not.toContain(
      locale === 'en' ? 'All versions people added' : '人が追加したバージョン',
    )
  },
)

test.each(['en', 'ja'] as const)(
  'managed %s controls describe protection and the extra current version',
  (locale) => {
    const html = renderToStaticMarkup(
      <LocaleProvider locale={locale}>
        <RetentionEditor
          artifactId="s1"
          retainVersions={1}
          publisherManaged
          extraProtectedCurrentVersion
        />
      </LocaleProvider>,
    )
    expect(html).toContain(
      locale === 'en'
        ? 'The older current scheduled version is also kept.'
        : '現在のバージョンに設定されている古い定期更新のバージョンも残しています。',
    )
    expect(html).toMatch(
      /role="radiogroup"[^>]*aria-describedby="[^"]+-protection"/,
    )
    expect(html).toMatch(/<input[^>]*aria-describedby="[^"]+-protection"/)
    expect(html).toMatch(
      new RegExp(
        `<fieldset[^>]*><legend[^>]*>${locale === 'en' ? 'Version retention' : '残すバージョン数の設定'}</legend>(?:(?!</fieldset>).)*role="radiogroup"`,
      ),
    )
  },
)
