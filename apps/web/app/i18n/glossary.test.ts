import { expect, test } from 'vitest'
import ja from './ja.json'

const HOME_AS_PAGE_NAME = new Set([
  'root.error.missing.description',
  'tb.home',
  'tb.homeView',
  'vw.homeLink',
  'project.home',
  'lp.nav.home',
])

test('Japanese uses ホーム only as a page name (docs/reference/glossary.md)', () => {
  const found = Object.entries(ja)
    .filter(([, text]) => text.includes('ホーム'))
    .map(([key]) => key)
    .filter((key) => !HOME_AS_PAGE_NAME.has(key))
  expect(found).toEqual([])
})
