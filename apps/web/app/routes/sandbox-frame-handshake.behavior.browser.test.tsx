import { act } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import { VIOLATION_REPORTER_SCRIPT_BODY } from '~/lib/csp-reporter'
import { REPORTER_BEFORE_ACK_SCRIPT_BODY } from '~/test/reporter-before-ack.generated'
import { SandboxFrame } from './a.$id/+components/sandbox-frame'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('~/hooks/use-t', async () => {
  const { bindI18n } = await import('~/lib/i18n')
  return { useT: () => bindI18n('en') }
})

vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useViewTransitionState: () => false,
}))

type RecordingWindow = Window & { received?: string[] }

const reportingDocument = (
  reporter = VIOLATION_REPORTER_SCRIPT_BODY,
) => `<!doctype html><html><head><script>${reporter}</script><script>
  window.received = [];
  addEventListener('message', (event) => {
    if (event.source === parent && event.data && event.data.source === 'artifactshare-parent')
      window.received.push(event.data.kind);
  });
</script></head><body><main data-comment-content><p>Handshake document</p></main></body></html>`

let root: Root | undefined
let documentUrl: string | undefined

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  if (documentUrl) URL.revokeObjectURL(documentUrl)
  documentUrl = undefined
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function view(url: string) {
  return (
    <SandboxFrame
      renderType="html"
      canViewEnvironmentDiagnostics={false}
      shareableId="abc123def4"
      versionId="v1"
      url={url}
      name="Handshake test"
      mermaidEnabled={false}
      textAnchorsEnabled={false}
      linkNavigationMode="document"
      bundlePaths={[]}
      fallbackToIndex={false}
      commentThreads={[]}
      targetThreadId={null}
      highlightThreadId={null}
      followsAppTheme={false}
      onTextSelection={() => {}}
      onTextSelectionClear={() => {}}
      onThreadSelect={() => {}}
      onOutsidePointerDown={() => {}}
      sandboxPermissions="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
    />
  )
}

function reportingDocumentUrl(reporter?: string) {
  documentUrl = URL.createObjectURL(
    new Blob([reportingDocument(reporter)], { type: 'text/html' }),
  )
  return documentUrl
}

const stateOf = (host: HTMLElement) =>
  host.querySelector('[data-sandbox-state]')?.getAttribute('data-sandbox-state')

const received = (frame: HTMLIFrameElement) =>
  (frame.contentWindow as RecordingWindow | null)?.received ?? []

function frameLoaded(frame: HTMLIFrameElement) {
  return new Promise<void>((resolve) =>
    frame.addEventListener('load', () => resolve(), { once: true }),
  )
}

async function expectAcknowledged(host: HTMLElement, frame: HTMLIFrameElement) {
  await vi.waitFor(() => {
    expect(stateOf(host)).toBe('ready')
    const kinds = received(frame)
    expect(kinds).toContain('ready-check')
    expect(kinds).toContain('external-link-policy')
    expect(kinds.indexOf('ready-check')).toBeLessThan(
      kinds.indexOf('external-link-policy'),
    )
  })
}

const reporters = [
  ['the current reporter', VIOLATION_REPORTER_SCRIPT_BODY],
  [
    'a reporter from before the acknowledgement',
    REPORTER_BEFORE_ACK_SCRIPT_BODY,
  ],
] as const

test.each(reporters)(
  'a frame that loads after the parent listens is acknowledged, with %s',
  async (_name, reporter) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root!.render(view(reportingDocumentUrl(reporter))))
    const frame = host.querySelector('iframe')!
    await expectAcknowledged(host, frame)
  },
)

test('a frame that announced before the parent hydrated answers its hello', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>(() => {})),
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  const url = reportingDocumentUrl()
  host.replaceChildren(
    document.createRange().createContextualFragment(renderToString(view(url))),
  )
  const frame = host.querySelector('iframe')!
  await frameLoaded(frame)
  expect(received(frame)).toEqual([])
  await act(async () => {
    root = hydrateRoot(host, view(url))
  })
  expect(host.querySelector('iframe')).toBe(frame)
  await expectAcknowledged(host, frame)
  expect(received(frame)[0]).toBe('hello')
})

test.each(reporters)(
  'a reloaded frame is acknowledged again, with %s',
  async (_name, reporter) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root!.render(view(reportingDocumentUrl(reporter))))
    const frame = host.querySelector('iframe')!
    await expectAcknowledged(host, frame)
    const before = frame.contentWindow!.document
    const reloaded = frameLoaded(frame)
    frame.contentWindow!.location.reload()
    await reloaded
    expect(frame.contentWindow!.document).not.toBe(before)
    await expectAcknowledged(host, frame)
  },
)
