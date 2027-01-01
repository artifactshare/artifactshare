// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AvatarMenu } from './avatar-menu'

type RootData = {
  appTheme: 'system'
  updatesNotice?: { slug?: string; dot: boolean; new: boolean }
  accessRequestNotice?: { count: number }
}

const state = vi.hoisted(() => ({
  rootData: { appTheme: 'system' } as RootData,
  openChange: undefined as ((open: boolean) => void) | undefined,
}))

vi.mock('react-router', () => ({
  useFetcher: () => ({ formData: null, submit: vi.fn() }),
  useNavigate: () => vi.fn(),
  useRouteLoaderData: () => state.rootData,
}))

vi.mock('~/components/app/access-requests-sheet', () => ({
  AccessRequestsSheet: () => null,
}))

vi.mock('@artifactshare/ui/dropdown-menu', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    DropdownMenu: ({
      children,
      onOpenChange,
    }: {
      children: ReactNode
      onOpenChange?: (open: boolean) => void
    }) => {
      state.openChange = onOpenChange
      return <div>{children}</div>
    },
    DropdownMenuTrigger: Pass,
    DropdownMenuContent: Pass,
    DropdownMenuItem: Pass,
    DropdownMenuLabel: () => null,
    DropdownMenuSeparator: () => null,
    DropdownMenuSub: () => null,
    DropdownMenuSubTrigger: () => null,
    DropdownMenuSubContent: () => null,
    DropdownMenuRadioGroup: () => null,
    DropdownMenuRadioItem: () => null,
  }
})

vi.mock('@artifactshare/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}))

const fetchMock = vi.fn()
let container: HTMLDivElement
let root: Root

const user = {
  id: 'user-1',
  email: 'user@example.com',
  name: 'User',
  image: null,
  initial: 'U',
}

async function render(rootData: RootData) {
  state.rootData = rootData
  await act(async () => root.render(<AvatarMenu user={user} variant="shell" />))
}

async function openMenu() {
  await act(async () => state.openChange?.(true))
}

const text = () => container.innerHTML
const newUpdates = `${user.email}. New updates are available`
const pendingRequests = (count: number) =>
  `You have ${count} pending access requests. ${user.email}`
const noticeCalls = () =>
  fetchMock.mock.calls.filter(([url]) => url === '/notice-updates').length

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/api/access-requests/count'
        ? Response.json({ count: 5 })
        : new Response(null),
    ),
  )
  vi.stubGlobal('fetch', fetchMock)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

test('a new updates notice from the loader shows the dot again and notices again', async () => {
  await render({
    appTheme: 'system',
    updatesNotice: { slug: 'first', dot: true, new: true },
  })
  expect(text()).toContain(newUpdates)

  await openMenu()
  expect(text()).not.toContain(newUpdates)
  expect(noticeCalls()).toBe(1)

  await render({
    appTheme: 'system',
    updatesNotice: { slug: 'first', dot: true, new: true },
  })
  expect(text()).not.toContain(newUpdates)

  await render({
    appTheme: 'system',
    updatesNotice: { slug: 'second', dot: true, new: true },
  })
  expect(text()).toContain(newUpdates)

  await openMenu()
  expect(text()).not.toContain(newUpdates)
  expect(noticeCalls()).toBe(2)
})

test('a refreshed access request count holds until the loader count changes', async () => {
  await render({ appTheme: 'system', accessRequestNotice: { count: 2 } })
  expect(text()).toContain(pendingRequests(2))

  await openMenu()
  await vi.waitFor(() => expect(text()).toContain(pendingRequests(5)))

  await render({ appTheme: 'system', accessRequestNotice: { count: 2 } })
  expect(text()).toContain(pendingRequests(5))

  await render({ appTheme: 'system', accessRequestNotice: { count: 3 } })
  expect(text()).toContain(pendingRequests(3))
})
