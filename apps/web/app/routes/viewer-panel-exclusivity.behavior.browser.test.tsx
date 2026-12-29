// NOTE: vitest browser mode cannot load test files inside a directory whose
// name contains `$`, so this viewer test lives beside `a.$id/`.
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import '~/app.css'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import type { CommentThreadView } from '~/lib/comments'
import {
  ViewerShell,
  type ViewerShellArtifact,
} from './a.$id/+components/viewer-shell'

const at = '2026-05-01T00:00:00.000Z'
const owner = {
  id: 'owner-1',
  name: 'Owner Person',
  email: 'owner@example.com',
  image: null,
  initial: 'O',
}
const thread: CommentThreadView = {
  id: 'thread-1',
  status: 'open',
  subject: { kind: 'artifact' },
  createdAt: at,
  updatedAt: at,
  resolvedAt: null,
  canResolve: false,
  messageCount: 1,
  replyCount: 0,
  olderCursor: null,
  messages: [
    {
      id: 'thread-1-message',
      body: 'Please take a look',
      createdAt: at,
      updatedAt: at,
      agent: null,
      canEdit: false,
      canDelete: false,
      author: owner,
    },
  ],
}
const artifact: ViewerShellArtifact = {
  id: 's1',
  artifactKind: 'html_page' as const,
  storageKey: 's1/index.html',
  name: 'demo.html',
  derivedTitle: 'Demo document',
  titleOverride: null,
  ownerId: owner.id,
  ownerName: owner.name,
  ownerEmail: owner.email,
  ownerImage: null,
  ownerInitial: owner.initial,
  viewCount: 1,
  visibility: 'private',
  workspaceHd: null,
  availableVisibilities: ['private'],
  grants: [],
  comments: [thread],
}
const accessRequests = {
  received: [
    {
      id: 'request-1',
      shareableId: 's1',
      shareableTitle: 'Demo document',
      requesterName: 'Asking Person',
      requesterEmail: 'asking@example.com',
      projectId: null,
      projectName: null,
      canGrantArtifact: true,
      canGrantProject: false,
      requestedAt: at,
    },
  ],
  sent: [],
  receivedPendingCount: 1,
}

class UnavailableSocket extends EventTarget {
  static OPEN = 1
  static CONNECTING = 0
  readyState = 0
  send() {}
  close() {
    this.readyState = 3
  }
}

let root: Root | undefined
let router: ReturnType<typeof createMemoryRouter> | undefined

function openPanelTitles() {
  return Array.from(
    document.querySelectorAll('[data-slot="sheet-content"]'),
    (panel) =>
      panel.querySelector('[data-slot="sheet-title"]')?.textContent?.trim() ??
      '',
  )
}

async function mountViewer(entry: string) {
  vi.stubGlobal('WebSocket', UnavailableSocket)
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/access-requests'))
      return Promise.resolve(Response.json(accessRequests))
    return Promise.reject(
      new Error(`unexpected request: ${url} ${init?.method}`),
    )
  })
  const created = createMemoryRouter(
    [
      {
        path: '/a/:id',
        element: (
          <TooltipProvider>
            <ViewerShell
              artifact={artifact}
              user={owner}
              renderType="html"
              sandboxUrl={null}
              bundlePaths={[]}
            />
          </TooltipProvider>
        ),
      },
    ],
    { initialEntries: [entry] },
  )
  router = created
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  root.render(<RouterProvider router={created} />)
  return created
}

afterEach(() => {
  root?.unmount()
  router?.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test('an access request opened from the URL replaces the open comments panel', async () => {
  const viewer = await mountViewer('/a/s1?comment=thread-1')
  await expect.element(page.getByText('Please take a look')).toBeVisible()
  await vi.waitFor(() => expect(openPanelTitles()).toEqual(['Comments']), {
    timeout: 5000,
  })

  await viewer.navigate('/a/s1?access-request=request-1')

  await vi.waitFor(
    () => expect(openPanelTitles()).toEqual(['Access requests']),
    { timeout: 5000 },
  )
})
