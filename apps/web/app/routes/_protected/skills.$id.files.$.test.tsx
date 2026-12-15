import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import type { SkillFileView } from '~/services/skill/skill-page.server'
import type { Route } from './+types/skills.$id.files.$'
import SkillFilePage from './skills.$id.files.$'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const VIEW: SkillFileView = {
  skill: { id: 's1', title: 'Proposal', official: null },
  version: { number: 2, current: false },
  files: [
    { path: '/SKILL.md', script: false },
    { path: '/references/format.md', script: false },
    { path: '/scripts/check.py', script: true },
  ],
  path: '/references/format.md',
  size: 35,
  content: { kind: 'text', text: '# Format\n\nOne heading per project.\n' },
}

function render(view: SkillFileView) {
  const router = createMemoryRouter(
    [
      {
        path: '/skills/:id/files/*',
        element: (
          <SkillFilePage {...({ loaderData: view } as Route.ComponentProps)} />
        ),
      },
    ],
    { initialEntries: ['/skills/s1/files/references/format.md'] },
  )
  return renderToStaticMarkup(<RouterProvider router={router} />)
}

test('shows the file of that version and links its other files in the same version', () => {
  const html = render(VIEW)
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  expect(text).toContain('One heading per project.')
  expect(text).toContain('v2 · Past version')
  expect(text).toContain('Files in v2')
  expect(html).toContain('href="/skills/s1"')
  expect(html).toContain('href="/skills/s1/files/SKILL.md?version=2"')
  expect(html).toContain('href="/skills/s1/files/scripts/check.py?version=2"')
  expect(html).not.toContain('href="/skills/s1/files/references/format.md')
  expect(html).not.toContain('href="/a/')
})

test('links the current version without a version number, and says when a file cannot be shown as text', () => {
  const html = render({
    ...VIEW,
    version: { number: 3, current: true },
    content: { kind: 'binary' },
  })
  expect(html).toContain('Current version')
  expect(html).toContain('href="/skills/s1/files/SKILL.md"')
  expect(html).toContain('This file can&#x27;t be shown as text.')
})
