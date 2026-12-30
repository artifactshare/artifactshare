// @vitest-environment happy-dom

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import Consent, { consentInfoFrom } from './consent'
import {
  chooseMcpAccess,
  loadMcpAccess,
  oauthClientInfo,
  oauthConsent,
} from '~/lib/auth-client'
import type { AuthFetchResult } from '~/lib/auth-client'

vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useSearchParams: () => [consentParams],
}))
vi.mock('~/lib/auth-client', () => ({
  chooseMcpAccess: vi.fn(),
  loadMcpAccess: vi.fn(),
  oauthClientInfo: vi.fn(),
  oauthConsent: vi.fn(),
}))
vi.mock('~/components/app/focused-flow-brand', () => ({
  FocusedFlowBrand: () => <a href="/">Artifact Share</a>,
}))
vi.mock('~/components/app/landing-shell', () => ({
  LandingHero: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
  LandingShell: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}))
vi.mock('@artifactshare/ui/button', () => ({
  Button: ({ children, ...props }: React.ComponentProps<'button'>) => (
    <button {...props}>{children}</button>
  ),
}))

const ACCOUNT = { email: 'person@example.com', workspace: 'example.com' }
let consentParams = new URLSearchParams()
const oauthClientInfoMock = vi.mocked(oauthClientInfo)
const oauthConsentMock = vi.mocked(oauthConsent)
const loadMcpAccessMock = vi.mocked(loadMcpAccess)
const chooseMcpAccessMock = vi.mocked(chooseMcpAccess)
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('/consent', () => {
  beforeEach(() => {
    consentParams = new URLSearchParams('client_id=client&scope=openid')
    oauthClientInfoMock.mockReset()
    oauthConsentMock.mockReset()
    chooseMcpAccessMock.mockReset()
    loadMcpAccessMock.mockReset().mockResolvedValue('write')
    document.body.innerHTML = ''
  })

  test('uses the client name and scopes from the consent URL', () => {
    expect(
      consentInfoFrom({ data: { client_name: 'Example app' } }, [
        'openid',
        'profile',
      ]),
    ).toEqual({
      kind: 'ready',
      name: 'Example app',
      scopes: ['openid', 'profile'],
      access: null,
    })
  })

  async function openFileRequest() {
    consentParams = new URLSearchParams(
      'client_id=client&scope=openid+artifactshare%3Aaccess',
    )
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Example app' },
    })
    oauthConsentMock.mockResolvedValue({ data: {} })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    const click = (selector: string) =>
      React.act(async () => {
        container.querySelector<HTMLButtonElement>(selector)!.click()
      })
    return {
      container,
      click,
      unmount: () => React.act(async () => root.unmount()),
    }
  }

  test('allows reading and writing unless the person picks reading', async () => {
    const page = await openFileRequest()
    await page.click('button:not([role="radio"])')
    expect(chooseMcpAccessMock).toHaveBeenLastCalledWith('client', 'write')

    await page.click('#consent-access-read')
    await page.click('button:not([role="radio"])')
    expect(chooseMcpAccessMock).toHaveBeenLastCalledWith('client', 'read')
    expect(oauthConsentMock).toHaveBeenLastCalledWith(true)
    await page.unmount()
  })

  test('does not allow the app when the choice could not be stored', async () => {
    const page = await openFileRequest()
    chooseMcpAccessMock.mockRejectedValue(new Error('offline'))
    await page.click('button:not([role="radio"])')
    expect(oauthConsentMock).not.toHaveBeenCalled()
    expect(page.container.querySelector('[role="alert"]')).not.toBeNull()
    await page.unmount()
  })

  test('asking again keeps an earlier read-only choice', async () => {
    loadMcpAccessMock.mockResolvedValue('read')
    const page = await openFileRequest()
    await page.click('button:not([role="radio"])')
    expect(chooseMcpAccessMock).toHaveBeenLastCalledWith('client', 'read')
    await page.unmount()
  })

  test('denying stores no choice', async () => {
    const page = await openFileRequest()
    const buttons = page.container.querySelectorAll<HTMLButtonElement>(
      'button:not([role="radio"])',
    )
    await React.act(async () => buttons[1]!.click())
    expect(chooseMcpAccessMock).not.toHaveBeenCalled()
    expect(oauthConsentMock).toHaveBeenCalledWith(false)
    await page.unmount()
  })

  test('an app that does not ask for files gets no access choice', async () => {
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Example app' },
    })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    expect(container.querySelector('[role="radio"]')).toBeNull()
    await React.act(async () => root.unmount())
  })

  test('our own app asks to sign in and names the account it will use', async () => {
    consentParams = new URLSearchParams(
      'client_id=artifactshare-meetings&scope=offline_access+files%3Aapp+meetings%3Awrite',
    )
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Artifact Share Meetings' },
    })
    oauthConsentMock.mockResolvedValue({ data: {} })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    expect(container.querySelector('h1')?.textContent).toBe(
      'Sign in to Artifact Share Meetings',
    )
    expect(container.textContent).toContain(ACCOUNT.email)
    expect(
      [...container.querySelectorAll('li')].map((item) => item.textContent),
    ).toEqual([
      'Create files, and view, update, move, and delete the files it created',
      'Add meeting records to those files',
    ])
    expect(container.textContent).not.toMatch(/MCP connection|files:app/)
    const allow = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Sign in',
    )
    await React.act(async () => allow!.click())
    expect(chooseMcpAccessMock).not.toHaveBeenCalled()
    expect(oauthConsentMock).toHaveBeenCalledWith(true)
    await React.act(async () => root.unmount())
  })

  test('falls back to trusted client metadata when client_name is empty', () => {
    expect(
      consentInfoFrom({ data: { client_uri: 'https://client.example/app' } }, [
        'openid',
      ]),
    ).toEqual({
      kind: 'ready',
      name: 'client.example',
      scopes: ['openid'],
      access: null,
    })
  })

  test.each([
    [{ data: {} }, ['openid', 'profile']],
    [{ data: { client_name: 'Example app' } }, []],
    [{ data: { client_name: null } }, ['openid']],
    [{ data: [] }, ['openid']],
    [null, ['openid']],
    [{ error: { status: 500 } }, ['openid']],
  ])('fails closed when consent details are incomplete: %s', (res, scopes) => {
    expect(consentInfoFrom(res, scopes)).toEqual({ kind: 'unavailable' })
  })

  test('renders the flow title as the page heading', () => {
    const html = renderToStaticMarkup(
      <Consent loaderData={{ account: ACCOUNT }} />,
    )

    expect(html).toContain('<h1')
    expect(html).toContain('Allow MCP connection</h1>')
  })

  test('keeps loading non-interactive until client info is ready', async () => {
    let resolveInfo!: (value: AuthFetchResult) => void
    oauthClientInfoMock.mockReturnValue(
      new Promise((resolve) => {
        resolveInfo = resolve
      }),
    )
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    expect(container.querySelector('button')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'Loading connection details…',
    )

    await React.act(async () => {
      resolveInfo({ data: { client_name: 'Example app' } })
    })
    expect(container.querySelector('button')?.textContent).toBe('Allow')
    await React.act(async () => root.unmount())
  })

  test.each([
    [
      { data: { client_uri: 'https://trusted.example/app' } },
      'trusted.example',
    ],
    [
      { data: { client_name: '', client_id: 'server-client' } },
      'server-client',
    ],
    [
      {
        data: {
          client_name: '   ',
          client_uri: 'not a URL',
          client_id: 'server-client',
        },
      },
      'server-client',
    ],
  ])(
    'keeps Allow and displays a safe fallback when client_name is missing or empty: %s',
    async (response, displayName) => {
      consentParams = new URLSearchParams(
        'client_id=client&scope=openid&redirect_uri=https%3A%2F%2Fspoofed.example%2Fcallback',
      )
      oauthClientInfoMock.mockResolvedValue(response)
      const container = document.createElement('div')
      const root = createRoot(container)

      await React.act(async () =>
        root.render(<Consent loaderData={{ account: ACCOUNT }} />),
      )

      expect(container.textContent).toContain(displayName)
      expect(container.textContent).not.toContain('spoofed.example')
      expect(container.querySelector('button')?.textContent).toBe('Allow')
      await React.act(async () => root.unmount())
    },
  )

  test('resets to loading when consent parameters change', async () => {
    let resolveInfo!: (value: AuthFetchResult) => void
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Example app' },
    })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    expect(container.querySelector('button')?.textContent).toBe('Allow')

    oauthClientInfoMock.mockReturnValue(
      new Promise((resolve) => {
        resolveInfo = resolve
      }),
    )
    await React.act(async () => {
      consentParams = new URLSearchParams('client_id=other&scope=profile')
      root.render(<Consent loaderData={{ account: ACCOUNT }} />)
    })
    expect(container.querySelector('button')).toBeNull()
    resolveInfo({ data: { client_name: 'Other app' } })
    await React.act(async () => {})
    await React.act(async () => root.unmount())
  })

  test('shows fail-closed Close after unavailable result', async () => {
    oauthClientInfoMock.mockRejectedValue(new Error('missing'))
    oauthConsentMock.mockResolvedValue({ data: {} })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    const close = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Close',
    )
    expect(close).toBeDefined()
    expect(
      [...container.querySelectorAll('button')].map(
        (button) => button.textContent,
      ),
    ).toEqual(['Close'])
    await React.act(async () => close!.click())
    expect(oauthConsentMock).toHaveBeenCalledWith(false)
    await React.act(async () => root.unmount())
  })

  test('shows fail-closed Close after malformed client info', async () => {
    oauthClientInfoMock.mockResolvedValue({ data: [] })
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )

    expect(container.querySelector('button')?.textContent).not.toBe('Allow')
    expect(container.textContent).toContain('Close')
    await React.act(async () => root.unmount())
  })

  test('ignores an old consent failure after the request changes', async () => {
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Example app' },
    })
    let rejectConsent!: (reason?: unknown) => void
    oauthConsentMock.mockReturnValue(
      new Promise((_, reject) => {
        rejectConsent = reject
      }),
    )
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    await React.act(async () => container.querySelector('button')!.click())
    consentParams = new URLSearchParams('client_id=other&scope=profile')
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Other app' },
    })
    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    rejectConsent(new Error('old request failed'))
    await React.act(async () => {})

    expect(container.textContent).not.toContain(
      'Could not complete the request. Please try again.',
    )
    await React.act(async () => root.unmount())
  })

  test('does not redirect from an old consent success after the request changes', async () => {
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Example app' },
    })
    let resolveConsent!: (value: AuthFetchResult) => void
    oauthConsentMock.mockReturnValue(
      new Promise((resolve) => {
        resolveConsent = resolve
      }),
    )
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    const originalHref = window.location.href
    await React.act(async () => container.querySelector('button')!.click())
    consentParams = new URLSearchParams(
      'client_id=client&scope=openid&state=new-state',
    )
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Other app' },
    })
    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    resolveConsent({ data: { url: 'https://old.example/callback' } })
    await React.act(async () => {})

    expect(window.location.href).toBe(originalHref)
    expect(container.textContent).not.toContain(
      'Could not complete the request. Please try again.',
    )
    await React.act(async () => root.unmount())
  })

  test.each([
    { answer: { url: '#came-back', redirect: true }, visits: '' },
    { answer: { url: '#came-back' }, visits: '#came-back' },
  ])(
    'goes to the address of the app only when the auth client does not: $answer',
    async ({ answer, visits }) => {
      window.location.hash = ''
      oauthClientInfoMock.mockResolvedValue({
        data: { client_name: 'Example app' },
      })
      oauthConsentMock.mockResolvedValue({ data: answer })
      const container = document.createElement('div')
      const root = createRoot(container)

      await React.act(async () =>
        root.render(<Consent loaderData={{ account: ACCOUNT }} />),
      )
      await React.act(async () => container.querySelector('button')!.click())

      expect(window.location.hash).toBe(visits)
      expect(container.textContent).not.toContain(
        'Could not complete the request. Please try again.',
      )
      window.location.hash = ''
      await React.act(async () => root.unmount())
    },
  )

  test('ignores an old decision failure when only consent query identity changes', async () => {
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'Example app' },
    })
    let rejectConsent!: (reason?: unknown) => void
    oauthConsentMock.mockReturnValue(
      new Promise((_, reject) => {
        rejectConsent = reject
      }),
    )
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    await React.act(async () => container.querySelector('button')!.click())
    consentParams = new URLSearchParams(
      'scope=openid&state=new-state&client_id=client',
    )
    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    rejectConsent(new Error('old request failed'))
    await React.act(async () => {})

    expect(container.textContent).not.toContain(
      'Could not complete the request. Please try again.',
    )
    await React.act(async () => root.unmount())
  })

  test('pressing Allow on an expired request says so, names the app to restart from, and drops the buttons that cannot work', async () => {
    const exp = Math.floor(Date.now() / 1000) - 1
    consentParams = new URLSearchParams(
      `client_id=client&scope=openid&exp=${exp}`,
    )
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'opencode' },
    })
    oauthConsentMock.mockResolvedValue({
      error: { status: 400, message: 'invalid_signature' },
    })
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    const before = container.querySelectorAll('button').length
    await React.act(async () => container.querySelector('button')!.click())

    expect(before).toBe(2)
    expect(container.textContent).toContain(
      'This connection request has expired',
    )
    expect(container.textContent).toContain(
      'start the connection again from opencode',
    )
    expect(container.querySelector('h1')?.textContent).toBe(
      'This connection request has expired',
    )
    expect(container.textContent).not.toContain('Requested access')
    expect(container.querySelectorAll('button')).toHaveLength(0)
    await React.act(async () => root.unmount())
  })

  test('a decision that fails after the request expired shows the expired state, not try again', async () => {
    const exp = Math.floor(Date.now() / 1000) + 60
    consentParams = new URLSearchParams(
      `client_id=client&scope=openid&exp=${exp}`,
    )
    oauthClientInfoMock.mockResolvedValue({
      data: { client_name: 'opencode' },
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    oauthConsentMock.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 61_000)
      return { error: { status: 400, message: 'invalid_signature' } }
    })
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(<Consent loaderData={{ account: ACCOUNT }} />),
    )
    await React.act(async () => container.querySelector('button')!.click())

    expect(container.textContent).toContain(
      'This connection request has expired',
    )
    expect(container.textContent).not.toContain('Please try again')
    await React.act(async () => root.unmount())
    vi.useRealTimers()
  })
})
