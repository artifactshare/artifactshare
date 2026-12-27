import {
  markdownImagePaths,
  renderMarkdownBody,
} from '@artifactshare/viewer-kit/markdown-renderer'
import { expect, test } from 'vitest'

test('a file name keeps its spaces', () => {
  const source =
    '![one](<images/図 1.png>) ![two](images/a%20b.png) [doc](<next page.md>)'

  expect(renderMarkdownBody(source)).toContain('src="images/図%201.png"')
  expect(renderMarkdownBody(source)).toContain('href="next%20page.md"')
  expect(markdownImagePaths(source, '/plan.md')).toEqual([
    '/images/図 1.png',
    '/images/a b.png',
  ])
})

test.each([
  '[x](<javascript:alert(1)>)',
  '[x](<java script:alert(1)>)',
  '[x](< javascript:alert(1)>)',
  '![x](<data:image/svg+xml,a b>)',
])('drops the unsafe destination in %s', (source) => {
  expect(renderMarkdownBody(source)).not.toMatch(/(?:src|href)="[^"]/)
})
