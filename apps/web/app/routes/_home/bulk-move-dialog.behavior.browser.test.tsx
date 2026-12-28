import { afterEach, describe, expect, test, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { LocaleProvider } from '~/hooks/use-t'
import type { FileRowData } from '~/lib/file-row-data'
import type { MoveDestinations } from '../a.$id/+components/move-shareable-dialog-state'
import { BulkBar } from './+components/bulk-bar'
import '~/app.css'

let root: Root | undefined

afterEach(() => {
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
})

const file = (
  id: string,
  visibility: FileRowData['visibility'],
  projectId: string | null = null,
): FileRowData => ({
  id,
  fileName: `${id}.html`,
  derivedTitle: id,
  titleOverride: null,
  artifactKind: 'html_page',
  ownerEmail: 'owner@example.com',
  ownerId: 'owner',
  ownerName: 'Owner',
  ownerImage: null,
  ownerInitial: 'O',
  ownerIsExternal: false,
  modifiedTime: null,
  registeredByMe: true,
  isOwner: true,
  visibility,
  viewCount: 0,
  commentCount: 0,
  projectId,
})

const destinations: MoveDestinations = {
  kind: 'ok',
  shareable: { id: 'a', title: 'a', adoptsProjectAudience: true },
  inbox: { isCurrent: true },
  projects: [
    {
      containerId: 'partners',
      name: 'Partners',
      baseVisibility: 'private',
      externalCount: 2,
      fileCount: 0,
      isCurrent: false,
    },
  ],
}

const clickNamed = async (role: string, name: string) => {
  const element = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(role)].find(
      (candidate) => candidate.textContent?.trim() === name,
    )
    expect(found).toBeDefined()
    return found!
  })
  element.click()
  return element
}

async function chooseSharedProject(files: FileRowData[]) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const bulk = {
    selected: files.map(({ id }) => id),
    busy: false,
    progress: null,
    toggle: () => {},
    clear: () => {},
    run: async () => ({ succeeded: [], failed: [] }),
  }
  const router = createMemoryRouter([
    { path: '/', element: <BulkBar bulk={bulk} files={files} /> },
    { path: '/api/shareables/:id/move', loader: () => destinations },
  ])
  root = createRoot(host)
  root.render(
    <LocaleProvider locale="en">
      <RouterProvider router={router} />
    </LocaleProvider>,
  )
  await clickNamed('button', 'Move to another place')
  const option = await clickNamed('[role="radio"]', 'Partners')
  await vi.waitFor(() =>
    expect(option.getAttribute('aria-checked')).toBe('true'),
  )
  return document.querySelector('[role="dialog"]')?.textContent ?? ''
}

const SHARED = 'files will become visible to people outside your organization'
const KEPT = 'Files set to Specific people keep the same viewers.'

describe('moving several files into a project with outside members', () => {
  test('says that private files keep their viewers, and warns of no sharing', async () => {
    const dialog = await chooseSharedProject([file('a', 'private')])
    expect(dialog).not.toContain(SHARED)
    expect(dialog).toContain(KEPT)
  })

  test('counts only the files that follow the project they are in', async () => {
    const dialog = await chooseSharedProject([
      file('a', 'private'),
      file('b', 'project', 'team'),
      file('c', 'link'),
      file('d', 'project', 'partners'),
    ])
    expect(dialog).toContain(`1 of 4 ${SHARED} (2).`)
    expect(dialog).toContain(KEPT)
  })

  test('stays silent when no selected file changes or could change', async () => {
    const dialog = await chooseSharedProject([file('c', 'link')])
    expect(dialog).not.toContain(SHARED)
    expect(dialog).not.toContain(KEPT)
  })
})
