import { afterEach, describe, expect, test, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { LocaleProvider } from '~/hooks/use-t'
import type { FileRowData } from '~/lib/file-row-data'
import type { MoveDestinations } from '../a.$id/+components/move-shareable-dialog-state'
import type {
  AudienceChange,
  AudiencePerson,
  MoveAudiencePreview,
} from '~/lib/move-audience-delta'
import { runBulkActions } from './+hooks/use-bulk-actions'
import { BulkBar } from './+components/bulk-bar'
import '~/app.css'

let root: Root | undefined

afterEach(() => {
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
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
  shareable: { id: 'a', title: 'a' },
  inbox: { isCurrent: true },
  projects: ['Partners', 'Design'].map((name) => ({
    containerId: name.toLowerCase(),
    name,
    fileCount: 0,
    isCurrent: false,
  })),
}

const person = (name: string, external = false): AudiencePerson => ({
  email: `${name.toLowerCase()}@example.com`,
  name,
  isYou: false,
  external,
})
const change = (
  people: AudiencePerson[],
  extra: Partial<AudienceChange> = {},
): AudienceChange => ({
  count: people.length,
  externalCount: people.filter(({ external }) => external).length,
  workspaceCount: 0,
  people,
  ...extra,
})
const preview = (
  overrides: Partial<MoveAudiencePreview> = {},
): MoveAudiencePreview => ({
  alreadyThere: 0,
  keep: {
    changedFiles: 0,
    opensToLaterMembers: false,
    gained: change([]),
    lost: change([]),
  },
  share: null,
  keptPrivate: null,
  slack: null,
  ...overrides,
})

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const find = (selector: string, name: string) =>
  vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(selector)].find(
      (candidate) => candidate.textContent?.includes(name),
    )
    if (!found) throw new Error(`no ${selector} named ${name}`)
    return found
  })
const says = (text: string) =>
  vi.waitFor(() => expect(dialog().textContent).toContain(text))
const moveButton = () =>
  [...dialog().querySelectorAll('button')].find((button) =>
    button.textContent?.startsWith('Move'),
  )!

let moved: { url: string; body: unknown }[] = []
let audienceRequests: string[] = []

async function openDialog(
  files: FileRowData[],
  audience: () => Response | Promise<Response>,
  destinationsResponse: () => Response = () => Response.json(destinations),
) {
  moved = []
  audienceRequests = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/shareables/move-audience')) {
        audienceRequests.push(url)
        return audience()
      }
      if (!init) return destinationsResponse()
      moved.push({ url, body: JSON.parse(String(init.body)) })
      return Response.json({ kind: 'ok' })
    }),
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  const bulk = {
    selected: files.map(({ id }) => id),
    busy: false,
    progress: null,
    toggle: () => {},
    clear: () => {},
    run: runBulkActions,
  }
  const router = createMemoryRouter([
    { path: '/', element: <BulkBar bulk={bulk} files={files} /> },
  ])
  root = createRoot(host)
  root.render(
    <LocaleProvider locale="en">
      <RouterProvider router={router} />
    </LocaleProvider>,
  )
  ;(await find('button', 'Move to another place')).click()
}

describe('moving several files', () => {
  test('names who gains and who loses access, and warns about outsiders', async () => {
    await openDialog([file('a', 'project', 'team'), file('b', 'private')], () =>
      Response.json(
        preview({
          keep: {
            changedFiles: 1,
            opensToLaterMembers: false,
            gained: change([person('Guest', true)]),
            lost: change([person('Ann'), person('Bob')]),
          },
          keptPrivate: 'external-members',
        }),
      ),
    )
    await says('2 files')
    ;(await find('[role="radio"]', 'Partners')).click()
    await says('Who can view changes for 1 of 2 files.')
    const [gained, lost] = dialog().querySelectorAll('dl > div')
    expect(gained!.textContent).toMatch(
      /^Will be able to view1 personGuestguest@example\.comExternal$/,
    )
    expect(lost!.textContent).toMatch(
      /^Will no longer be able to view2 peopleAnnBob$/,
    )
    await says('This gives access to 1 person outside your organization.')
    await says('Files set to Only me or Specific people keep the same viewers.')
    expect(audienceRequests).toEqual([
      '/api/shareables/move-audience?id=a&id=b&project=partners',
    ])
  })

  test('shows the effect of sharing private files, and sends that choice', async () => {
    await openDialog([file('a', 'private')], () =>
      Response.json(
        preview({
          share: {
            changedFiles: 1,
            opensToLaterMembers: false,
            gained: change([person('Carol')]),
            lost: change([]),
          },
        }),
      ),
    )
    ;(await find('[role="radio"]', 'Design')).click()
    await says('Carol')
    dialog().querySelector<HTMLElement>('[role="checkbox"]')!.click()
    await says('Who can view stays the same.')
    expect(dialog().textContent).not.toContain('Carol')
    moveButton().click()
    await vi.waitFor(() =>
      expect(moved).toEqual([
        {
          url: '/api/shareables/a/move',
          body: {
            destination: { project_id: 'design' },
            keep_visibility: true,
          },
        },
      ]),
    )
  })

  test('waits for the check before it can move, and can check again', async () => {
    let respond!: (response: Response) => void
    await openDialog(
      [file('a', 'private')],
      () => new Promise<Response>((resolve) => (respond = resolve)),
    )
    ;(await find('[role="radio"]', 'Partners')).click()
    await says('Checking who can view after the move…')
    expect(moveButton().disabled).toBe(true)
    respond(new Response(null, { status: 500 }))
    await says('Could not check who can view after the move.')
    expect(moveButton().disabled).toBe(true)
    ;(await find('[role="dialog"] button', 'Try again')).click()
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-busy="true"]')).not.toBeNull(),
    )
    respond(Response.json(preview()))
    await says('Who can view stays the same.')
    expect(moveButton().disabled).toBe(false)
  })

  test('counts long lists, people without names, and everyone in the workspace', async () => {
    const people = Array.from({ length: 7 }, (_, i) => person(`P${i}`))
    await openDialog([file('a', 'project', 'team')], () =>
      Response.json(
        preview({
          keep: {
            changedFiles: 1,
            opensToLaterMembers: false,
            gained: change([], { count: 40, workspaceCount: 40 }),
            lost: change([{ ...person('Me'), isYou: true }, ...people], {
              count: 11,
            }),
          },
        }),
      ),
    )
    ;(await find('[role="radio"]', 'Partners')).click()
    await says('Everyone in this workspace (40 newly added)')
    await says(
      'You will no longer be able to view, and cannot undo the move yourself.',
    )
    await says("3 people whose names you can't see")
    expect(dialog().textContent).not.toContain('P6')
    ;(await find('[role="dialog"] button', 'Show 3 more')).click()
    await says('P6')
    ;(await find('[role="dialog"] button', 'Show fewer')).click()
    await vi.waitFor(() => expect(dialog().textContent).not.toContain('P6'))
  })

  test('offers every place when the files are in different ones, and arrow keys choose', async () => {
    await openDialog(
      [file('a', 'private'), file('b', 'project', 'design')],
      () => Response.json(preview({ alreadyThere: 1 })),
    )
    await says('Several places')
    const home = await find('[role="radio"]', 'No project')
    expect((home as HTMLButtonElement).disabled).toBe(false)
    home.click()
    await says('1 file is already there and will not move.')
    home.focus()
    home.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    )
    await vi.waitFor(() =>
      expect(document.activeElement?.textContent).toContain('Partners'),
    )
    expect(document.activeElement?.getAttribute('aria-checked')).toBe('true')
  })

  test('can load the places again after a failure', async () => {
    let failing = true
    await openDialog(
      [file('a', 'private')],
      () => Response.json(preview()),
      () =>
        failing
          ? new Response(null, { status: 500 })
          : Response.json(destinations),
    )
    await says('Could not load the places you can move this to.')
    failing = false
    ;(await find('[role="dialog"] button', 'Try again')).click()
    await find('[role="radio"]', 'Partners')
  })
})
