import { LocaleProvider } from '~/hooks/use-t'
import { describe, expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { CspBanner } from './csp-banner'
import en from '~/i18n/en.json'
import ja from '~/i18n/ja.json'
const state = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ja' }))
const report = {
  id: '1',
  source: 'artifactshare',
  kind: 'csp-violation',
  directive: 'script-src',
  blockedURI: 'eval',
  sourceFile: null,
  lineNumber: null,
  sample: '<script>alert(1)</script>',
  disposition: 'report',
} as const
describe.each(['en', 'ja'] as const)('CSP groups in %s', (locale) => {
  test('environment-only copy never implies the file is broken and samples are escaped', () => {
    state.locale = locale
    const messages = locale === 'en' ? en : ja
    const html = renderToStaticMarkup(
      <LocaleProvider locale={state.locale}>
        <CspBanner
          violations={[{ ...report, classification: 'environment' }]}
        />
      </LocaleProvider>,
    )
    expect(html).toContain(messages['csp.banner.environmentSummaryOne'])
    expect(html).toContain(messages['csp.banner.environmentNoteOne'])
    expect(html).not.toContain(messages['csp.banner.summaryOne'])
    expect(html).not.toContain(messages['csp.banner.fileGroup'] + '</summary>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>')
  })

  test('environment note and summary follow the violation count', () => {
    state.locale = locale
    const messages = locale === 'en' ? en : ja
    const html = renderToStaticMarkup(
      <LocaleProvider locale={state.locale}>
        <CspBanner
          violations={[
            { ...report, classification: 'environment' },
            { ...report, id: '2', classification: 'environment' },
          ]}
        />
      </LocaleProvider>,
    )
    expect(html).toContain(
      messages['csp.banner.environmentSummaryOther'].replace('{n}', '2'),
    )
    expect(html).toContain(messages['csp.banner.environmentNoteOther'])
  })
  test.each([undefined, '', 'diagnostic sample'])(
    'only renders a sample label and code for a nonempty sample (%j)',
    (sample) => {
      state.locale = locale
      const messages = locale === 'en' ? en : ja
      const html = renderToStaticMarkup(
        <LocaleProvider locale={state.locale}>
          <CspBanner
            violations={[{ ...report, sample, classification: 'artifact' }]}
          />
        </LocaleProvider>,
      )
      expect(html.includes(messages['csp.banner.sampleLabel'])).toBe(
        Boolean(sample),
      )
      expect(html.includes('whitespace-pre-wrap')).toBe(Boolean(sample))
      if (sample) expect(html).toContain(sample)
    },
  )
  test('localizes the blocked resource sentence and keeps diagnostic values as escaped code', () => {
    state.locale = locale
    const html = renderToStaticMarkup(
      <LocaleProvider locale={state.locale}>
        <CspBanner
          violations={[
            {
              ...report,
              directive: '<script-src>',
              blockedURI: '<img src=x>',
              classification: 'artifact',
            },
          ]}
        />
      </LocaleProvider>,
    )
    const directive =
      '<code class="font-mono text-xs">&lt;script-src&gt;</code>'
    const uri = '<code class="font-mono text-xs">&lt;img src=x&gt;</code>'
    expect(html).toContain(
      locale === 'ja'
        ? `${directive} が ${uri} の読み込みを止めました`
        : `${directive} blocked ${uri}`,
    )
    expect(html).not.toContain('<img')
  })
  test('mixed streams have separate counts and artifact-only reports keep their summary', () => {
    state.locale = locale
    const messages = locale === 'en' ? en : ja
    const artifact = { ...report, classification: 'artifact' as const }
    const html = renderToStaticMarkup(
      <LocaleProvider locale={state.locale}>
        <CspBanner
          violations={[
            artifact,
            { ...report, id: '2', classification: 'environment' },
          ]}
        />
      </LocaleProvider>,
    )
    expect(html).toContain(messages['csp.banner.summaryOne'])
    expect(html).toContain(messages['csp.banner.environmentSummaryOne'])
    const ownOnly = renderToStaticMarkup(
      <LocaleProvider locale={state.locale}>
        <CspBanner violations={[artifact]} />
      </LocaleProvider>,
    )
    expect(ownOnly).not.toContain(messages['csp.banner.environmentNoteOne'])
    expect(ownOnly).toContain(messages['csp.banner.summaryOne'])
  })
})
test('English/Japanese diagnostic keys and placeholders match', () => {
  const keys = (messages: Record<string, string>) =>
    Object.keys(messages)
      .filter((key) => key.startsWith('csp.banner.'))
      .sort()
  expect(keys(en)).toEqual(keys(ja))
  for (const key of keys(en) as Array<keyof typeof en>)
    expect(ja[key].match(/\{\w+\}/g)).toEqual(en[key].match(/\{\w+\}/g))
})
