import { useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import '~/app.css'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { LocaleProvider } from '~/hooks/use-t'
import en from '~/i18n/en.json'
import { CommentReplyComposer } from './comment-thread-parts'
import { TextSelectionCommentPopover } from './text-selection-comment-popover'

vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useRevalidator: () => ({ revalidate: vi.fn() }),
}))

let root: Root | undefined
let host: HTMLElement | undefined
afterEach(() => {
  root?.unmount()
  host?.remove()
  vi.unstubAllGlobals()
})

function render(node: React.ReactNode) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<LocaleProvider locale="en">{node}</LocaleProvider>)
}

function ReplyHarness({ onSubmit }: { onSubmit: (body: string) => void }) {
  const [value, setValue] = useState('')
  return (
    <CommentReplyComposer
      variant="panel"
      value={value}
      pending={false}
      onChange={setValue}
      onSubmit={() => onSubmit(value)}
    />
  )
}

test.each(['{Meta>}{Enter}{/Meta}', '{Control>}{Enter}{/Control}'])(
  'a reply sends on %s and Enter alone starts a new line',
  async (chord) => {
    const onSubmit = vi.fn()
    render(<ReplyHarness onSubmit={onSubmit} />)
    const box = page.getByRole('textbox', { name: en['comments.replyLabel'] })
    await userEvent.click(box)
    await userEvent.keyboard(chord)
    expect(onSubmit).not.toHaveBeenCalled()
    await userEvent.keyboard('first{Enter}second')
    expect(onSubmit).not.toHaveBeenCalled()
    await userEvent.keyboard(chord)
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('first\nsecond')
  },
)

test('the text-selection composer posts on Cmd+Enter', async () => {
  const fetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(Response.json({ threads: [] })),
  )
  vi.stubGlobal('fetch', fetch)
  const onClose = vi.fn()
  render(
    <TooltipProvider>
      <TextSelectionCommentPopover
        shareableId="synthetic-artifact"
        anchor={{
          quotedText: 'Selected words',
          prefixText: '',
          suffixText: '',
          textStart: 0,
          textEnd: 14,
          cssPath: null,
          rect: { top: 100, left: 100, width: 100, height: 20 },
        }}
        isCurrentShareableId={() => true}
        onThreadsChange={() => {}}
        onClose={onClose}
      />
    </TooltipProvider>,
  )
  const box = page.getByRole('textbox', { name: en['comments.newLabel'] })
  await box.fill('Shortcut comment')
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
  const posts = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(posts).toHaveLength(1)
  expect(posts[0]![0]).toBe('/api/shareables/synthetic-artifact/comments')
  expect(JSON.parse(String(posts[0]![1]!.body))).toMatchObject({
    intent: 'create-thread',
    body: 'Shortcut comment',
  })
})
