import en from '~/i18n/en.json'
import ja from '~/i18n/ja.json'
// @vitest-environment happy-dom

import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { LocaleProvider } from '~/hooks/use-t'
import { RouterContextProvider } from 'react-router'
import type { SessionUser } from '~/lib/user'
import { userContext } from '~/middleware/context'
import Device, { loader, verifyStateFrom } from './device'

vi.mock('~/services/cli/cli-device-authority.server', () => ({
  loadAgentApprovalContext: vi.fn(),
}))
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useSearchParams: () => [deviceParams],
}))

let deviceParams = new URLSearchParams()
vi.mock('~/components/app/public-footer', () => ({
  PublicFooter: ({ variant }: { variant?: string }) => (
    <footer data-slot="public-footer" data-variant={variant} />
  ),
}))
vi.mock('~/lib/auth-client', () => ({
  deviceApprove: vi.fn(),
  deviceDeny: vi.fn(),
  deviceVerify: vi.fn(),
  loadDeviceAgentApproval: vi.fn().mockResolvedValue(null),
  signInToCurrentPage: vi.fn(),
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
vi.mock('~/components/layout/stack', () => ({
  Stack: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('~/components/app/project-candidate-picker', () => ({
  ProjectCandidatePicker: () => <div data-testid="project-picker" />,
}))
vi.mock('@artifactshare/ui/field', () => ({
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldLabel: ({ children }: { children: ReactNode }) => (
    <label>{children}</label>
  ),
  FieldError: ({ id, children }: { id?: string; children: ReactNode }) => (
    <div role="alert" id={id}>
      {children}
    </div>
  ),
}))
vi.mock('@artifactshare/ui/input', () => ({
  Input: (props: Record<string, unknown>) => <input {...props} />,
}))

function buttonLabel(button: Element) {
  const visible = button.cloneNode(true) as Element
  for (const hidden of visible.querySelectorAll('.invisible')) hidden.remove()
  return visible.textContent
}

function namedButton(container: Element, label: string) {
  return Array.from(container.querySelectorAll('button')).find(
    (button) => buttonLabel(button) === label,
  )!
}

const YES = en['device.ask.yes']
const NO = en['device.ask.no']
const ALLOW = en['device.approve']

function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const confirmCode = (container: Element) =>
  React.act(async () => namedButton(container, YES).click())

function describedText(container: Element, element: Element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => container.querySelector(`#${id}`)?.textContent)
    .join(' ')
}

function held(button: Element) {
  return button.getAttribute('aria-disabled') === 'true'
}

describe('/device', () => {
  let deviceVerifyMock: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    deviceParams = new URLSearchParams()
    const authClient = await import('~/lib/auth-client')
    deviceVerifyMock = vi.mocked(authClient.deviceVerify)
    deviceVerifyMock.mockReset()
    vi.mocked(authClient.deviceApprove).mockReset()
    vi.mocked(authClient.deviceDeny).mockReset()
    vi.mocked(authClient.loadDeviceAgentApproval).mockReset()
    vi.mocked(authClient.loadDeviceAgentApproval).mockResolvedValue(null)
    vi.mocked(authClient.signInToCurrentPage).mockReset()
    document.body.innerHTML = ''
  })

  test('allowing needs the code confirmed first, again after an edit or a new link', async () => {
    deviceParams = new URLSearchParams(
      'user_code=ab12-cd34&preset=agent&device_name=UntrustedSentinel',
    )
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const auth = await import('~/lib/auth-client')
    const container = document.createElement('div')
    const root = createRoot(container)
    const render = () =>
      React.act(async () =>
        root.render(
          <Device
            {...({ loaderData: { signedIn: true } } as Parameters<
              typeof Device
            >[0])}
          />,
        ),
      )
    try {
      await render()
      expect(container.textContent).toContain(en['device.approval_warning'])
      expect(container.textContent).not.toContain('UntrustedSentinel')
      expect(namedButton(container, ALLOW)).toBeUndefined()
      await confirmCode(container)
      expect(container.textContent).toContain(en['device.can.cli.all'])
      expect(container.textContent).not.toContain('UntrustedSentinel')
      expect(held(namedButton(container, ALLOW))).toBe(false)
      expect(describedText(container, namedButton(container, ALLOW))).toContain(
        en['device.can.cli.all'],
      )
      deviceParams = new URLSearchParams('user_code=ef56-gh78')
      await render()
      expect(namedButton(container, ALLOW)).toBeUndefined()
      await confirmCode(container)
      deviceParams = new URLSearchParams('user_code=ab12-cd34')
      await render()
      expect(namedButton(container, ALLOW)).toBeUndefined()
      const input = container.querySelector<HTMLInputElement>('#device-code')!
      await React.act(async () => setInput(input, 'EF56GH78'))
      expect(namedButton(container, ALLOW)).toBeUndefined()
      await confirmCode(container)
      await React.act(async () => namedButton(container, ALLOW).click())
      expect(auth.deviceApprove).toHaveBeenCalledWith('EF56GH78', undefined)
    } finally {
      await React.act(async () => root.unmount())
    }
  })

  test.each(['ab12-cd34', 'AB12CD34Z', ' ab12-cd34-z '])(
    'link code %s is sent normalized, only after it is confirmed',
    async (prefill) => {
      deviceParams = new URLSearchParams({ user_code: prefill })
      deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
      const auth = await import('~/lib/auth-client')
      const container = document.createElement('div')
      const root = createRoot(container)
      try {
        await React.act(async () =>
          root.render(
            <Device
              {...({ loaderData: { signedIn: true } } as Parameters<
                typeof Device
              >[0])}
            />,
          ),
        )
        expect(
          container.querySelector<HTMLInputElement>('#device-code')!.value,
        ).toBe('AB12-CD34')
        expect(deviceVerifyMock).toHaveBeenCalledWith('AB12CD34')
        await confirmCode(container)
        expect(auth.deviceApprove).not.toHaveBeenCalled()
        await React.act(async () => namedButton(container, ALLOW).click())
        expect(auth.deviceApprove).toHaveBeenCalledWith('AB12CD34', undefined)
        expect(container.querySelector('h1')?.textContent).toBe(
          en['device.result.approved'],
        )
        expect(container.textContent).toContain(
          en['device.result.approved.body'],
        )
        expect(container.querySelector('#device-code')).toBeNull()
      } finally {
        await React.act(async () => root.unmount())
      }
    },
  )

  test.each(['agent', 'publisher', 'unrestricted'])(
    'denial needs neither confirmation nor a %s choice',
    async (preset) => {
      deviceParams = new URLSearchParams('user_code=AB12CD34')
      deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
      const auth = await import('~/lib/auth-client')
      vi.mocked(auth.loadDeviceAgentApproval).mockResolvedValue(
        preset === 'agent'
          ? {
              preset: 'agent',
              deviceName: 'UntrustedSentinel',
              projectSelector: 'Unavailable',
              fixedProject: null,
              fixedProjectError: true,
            }
          : preset === 'publisher'
            ? {
                preset: 'publisher',
                requestedName: 'UntrustedSentinel',
                clients: [{ id: 'client1', name: 'Dashboard' }],
              }
            : null,
      )
      const container = document.createElement('div')
      const root = createRoot(container)
      try {
        await React.act(async () =>
          root.render(
            <Device
              {...({ loaderData: { signedIn: true } } as Parameters<
                typeof Device
              >[0])}
            />,
          ),
        )
        expect(container.textContent).not.toContain('UntrustedSentinel')
        const deny = namedButton(
          container,
          preset === 'agent' ? en['device.stop'] : NO,
        )
        expect(held(deny)).toBe(false)
        await React.act(async () => deny.click())
        expect(auth.deviceDeny).toHaveBeenCalledWith('AB12CD34')
      } finally {
        await React.act(async () => root.unmount())
      }
    },
  )

  test('a rejected publisher choice refreshes clients without claiming expiration or success', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    const auth = await import('~/lib/auth-client')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    vi.mocked(auth.loadDeviceAgentApproval)
      .mockResolvedValueOnce({
        preset: 'publisher',
        requestedName: 'Reports',
        clients: [],
      })
      .mockResolvedValue({
        preset: 'publisher',
        requestedName: 'Reports',
        clients: [{ id: 'client1', name: 'Reports' }],
      })
    vi.mocked(auth.deviceApprove).mockResolvedValue({ error: { status: 400 } })
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await React.act(async () =>
        root.render(
          <Device
            {...({
              loaderData: { signedIn: true, agentApproval: null },
            } as Parameters<typeof Device>[0])}
          />,
        ),
      )
      await confirmCode(container)
      await React.act(async () => namedButton(container, ALLOW).click())
      expect(container.textContent).toContain(en['device.retry'])
      expect(container.textContent).toContain(en['device.publisher.sameName'])
      expect(container.textContent).not.toContain(en['device.expired.title'])
      expect(container.textContent).not.toContain(en['device.result.approved'])
      expect(
        namedButton(container, en['device.approve.continue']),
      ).toBeDefined()
    } finally {
      await React.act(async () => root.unmount())
    }
  })

  test.each([
    ['expired', { error: { status: 410 } }, en['device.expired.title']],
    [
      'handled',
      { data: { status: 'already_handled' } },
      en['device.already_handled.title'],
    ],
    [
      'pending',
      { data: { status: 'pending' } },
      en['device.unavailable.title'],
    ],
    ['unavailable', { error: { status: 500 } }, en['device.unavailable.title']],
  ] as const)(
    'rechecks %s status when context disappears after pending verification',
    async (_label, result, message) => {
      deviceParams = new URLSearchParams('user_code=ab12-cd34')
      const auth = await import('~/lib/auth-client')
      deviceVerifyMock
        .mockResolvedValueOnce({ data: { status: 'pending' } })
        .mockResolvedValue(result)
      vi.mocked(auth.loadDeviceAgentApproval).mockImplementationOnce(
        async () => {
          expect(deviceVerifyMock).toHaveBeenCalledTimes(1)
          throw new Error('context disappeared')
        },
      )
      const container = document.createElement('div')
      const root = createRoot(container)
      try {
        await React.act(async () =>
          root.render(
            <Device
              {...({
                loaderData: { signedIn: true, agentApproval: null },
              } as Parameters<typeof Device>[0])}
            />,
          ),
        )
        expect(deviceVerifyMock).toHaveBeenCalledTimes(2)
        expect(container.textContent).toContain(message)
        expect(namedButton(container, YES)).toBeUndefined()
      } finally {
        await React.act(async () => root.unmount())
      }
    },
  )

  test.each([
    'expired',
    'unknown',
    'handled',
    'context-failure',
    'verification-failure',
  ] as const)(
    'publisher approval and reload preserve %s evidence',
    async (fault) => {
      deviceParams = new URLSearchParams('user_code=ab12-cd34')
      const auth = await import('~/lib/auth-client')
      const approval = {
        preset: 'publisher' as const,
        requestedName: 'Reports',
        clients: [],
      }
      deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
      vi.mocked(auth.loadDeviceAgentApproval).mockResolvedValue(approval)
      const container = document.createElement('div')
      const root = createRoot(container)
      const render = (key: string) =>
        React.act(async () =>
          root.render(
            <Device
              key={key}
              {...({
                loaderData: { signedIn: true, agentApproval: null },
              } as Parameters<typeof Device>[0])}
            />,
          ),
        )
      try {
        await render('initial')
        await confirmCode(container)
        const approve = namedButton(container, ALLOW)
        expect(held(approve)).toBe(false)
        vi.mocked(auth.deviceApprove).mockResolvedValue({
          error: { status: 400 },
        })
        if (fault === 'expired')
          deviceVerifyMock.mockResolvedValue({ error: { status: 410 } })
        if (fault === 'unknown')
          deviceVerifyMock.mockResolvedValue({ error: { status: 404 } })
        if (fault === 'handled')
          deviceVerifyMock.mockResolvedValue({
            data: { status: 'already_handled' },
          })
        if (fault === 'verification-failure')
          deviceVerifyMock.mockRejectedValue(new Error('transport unavailable'))
        if (fault === 'context-failure')
          vi.mocked(auth.loadDeviceAgentApproval).mockRejectedValue(
            new Error('context unavailable'),
          )
        await React.act(async () => approve.click())
        const message =
          fault === 'expired'
            ? en['device.expired.title']
            : fault === 'unknown'
              ? en['device.code.notFound']
              : fault === 'handled'
                ? en['device.already_handled.title']
                : en['device.unavailable.title']
        expect(container.textContent).toContain(message)
        expect(container.textContent).not.toContain(
          en['device.result.approved'],
        )
        expect(namedButton(container, YES)).toBeUndefined()
        await render('reload')
        expect(container.textContent).toContain(message)
        expect(namedButton(container, YES)).toBeUndefined()
        deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
        vi.mocked(auth.loadDeviceAgentApproval).mockResolvedValue(approval)
        await render('recovered')
        expect(namedButton(container, YES)).toBeDefined()
      } finally {
        await React.act(async () => root.unmount())
      }
    },
  )

  test.each([
    [
      { data: { status: 'pending' } },
      { kind: 'ready', code: 'AB12CD34', notice: false },
    ],
    [
      { data: { status: 'approved' } },
      { kind: 'done', code: 'AB12CD34', decision: 'approved' },
    ],
    [
      { data: { status: 'denied' } },
      { kind: 'done', code: 'AB12CD34', decision: 'denied' },
    ],
    [{ error: { status: 500 } }, { kind: 'unavailable', code: 'AB12CD34' }],
    [{ error: { status: 410 } }, { kind: 'expired', code: 'AB12CD34' }],
    [
      { error: { status: 400, error: 'expired_token' } },
      { kind: 'expired', code: 'AB12CD34' },
    ],
    [{ error: { status: 404 } }, { kind: 'not_found', code: 'AB12CD34' }],
    [{ data: { status: 'used' } }, { kind: 'already', code: 'AB12CD34' }],
    [{ error: { status: 400 } }, { kind: 'invalid', code: 'AB12CD34' }],
  ])('maps verify response %s to a fail-closed state', (response, expected) => {
    expect(verifyStateFrom(response, 'AB12CD34')).toEqual(expected)
  })

  test.each(['en', 'ja'] as const)(
    'pre-auth explains publishing and viewer sign-in separately (%s)',
    (locale) => {
      const html = renderToStaticMarkup(
        <LocaleProvider locale={locale}>
          <Device
            {...({ loaderData: { signedIn: false } } as Parameters<
              typeof Device
            >[0])}
          />
        </LocaleProvider>,
      )
      const expected =
        locale === 'en'
          ? [
              'first sign in here with Google or Microsoft.',
              'Email-code sign-in is only for viewing and commenting on shared files.',
            ]
          : [
              'Google または Microsoft でログインしてください。',
              'メールのコードでログインすると、共有ファイルの閲覧とコメントだけができます。',
            ]
      for (const sentence of expected) expect(html).toContain(sentence)
    },
  )

  test.each([
    ['', false],
    ['&account=user-a', false],
    ['&account=user-b', true],
  ])('compares the account an app asked for: "%s"', (query, isOtherAccount) => {
    const context = new RouterContextProvider()
    context.set(userContext, {
      id: 'user-a',
      email: 'dana@acme.example',
      hd: 'acme.example',
    } as SessionUser)
    const request = new Request(
      `https://as.test/device?user_code=AB12CD34${query}`,
    )
    expect(
      loader({ context, request } as unknown as Parameters<typeof loader>[0]),
    ).toMatchObject({
      signedIn: true,
      account: { email: 'dana@acme.example', workspace: 'acme.example' },
      isOtherAccount,
    })
  })

  test('names the account and offers no approval for another one', () => {
    const render = (isOtherAccount: boolean) =>
      renderToStaticMarkup(
        <Device
          {...({
            loaderData: {
              signedIn: true,
              account: {
                email: 'dana@acme.example',
                workspace: 'acme.example',
              },
              isOtherAccount,
            },
          } as Parameters<typeof Device>[0])}
        />,
      )
    expect(render(false)).toContain('<input')
    const other = render(true)
    expect(other).toContain('dana@acme.example')
    expect(other).toContain('Workspace: acme.example')
    expect(other).toContain('The app is waiting for a different account')
    expect(other).toContain('Copy link')
    expect(other).not.toContain('<input')
  })

  test('unauthenticated branch renders the minimal public footer', () => {
    const html = renderToStaticMarkup(
      <Device
        {...({ loaderData: { signedIn: false } } as Parameters<
          typeof Device
        >[0])}
      />,
    )
    expect(html).toContain('data-slot="public-footer" data-variant="minimal"')
    expect(html).toContain('<h1')
    expect(html).toContain('Confirm a sign-in</h1>')
  })

  test('signed-in approval branch renders the minimal public footer', () => {
    const html = renderToStaticMarkup(
      <Device
        {...({ loaderData: { signedIn: true } } as Parameters<
          typeof Device
        >[0])}
      />,
    )
    expect(html).toContain('data-slot="public-footer" data-variant="minimal"')
    expect(html).toContain('<h1')
    expect(html).toContain('Confirm a sign-in</h1>')
  })

  test('verifies a manually entered complete code when signed in', async () => {
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    const input = container.querySelector('input')!
    await React.act(async () => setInput(input, 'ab12-cd34'))

    expect(deviceVerifyMock).toHaveBeenCalledWith('AB12CD34')
    expect(container.textContent).toContain(en['device.approval_warning'])
    expect(namedButton(container, ALLOW)).toBeUndefined()
    await confirmCode(container)
    await React.act(async () => namedButton(container, ALLOW).click())
    expect(
      (await import('~/lib/auth-client')).deviceApprove,
    ).toHaveBeenCalledWith('AB12CD34', undefined)
    await React.act(async () => root.unmount())
  })

  test.each(['', 'AB12CD3'])(
    'does not verify incomplete code: %s',
    async (code) => {
      const container = document.createElement('div')
      const root = createRoot(container)
      await React.act(async () =>
        root.render(
          <Device
            {...({ loaderData: { signedIn: true } } as Parameters<
              typeof Device
            >[0])}
          />,
        ),
      )
      const input = container.querySelector('input')!
      await React.act(async () => setInput(input, code))
      await React.act(async () => {})
      expect(deviceVerifyMock).not.toHaveBeenCalled()
      expect(container.textContent).not.toContain(en['device.approval_warning'])
      await React.act(async () => root.unmount())
    },
  )

  test('verifies a complete code from the query as before', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})
    expect(deviceVerifyMock).toHaveBeenCalledWith('AB12CD34')
    await React.act(async () => root.unmount())
  })

  test('shows a fixed requested project without the editable picker', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const authClient = await import('~/lib/auth-client')
    vi.mocked(authClient.loadDeviceAgentApproval).mockResolvedValue({
      preset: 'agent',
      deviceName: 'UntrustedSentinel',
      projectSelector: 'Reports',
      fixedProject: {
        id: 'project-1',
        name: 'Reports',
        baseVisibility: 'workspace',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      fixedProjectError: false,
    })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await confirmCode(container)

    expect(container.querySelector('h1')?.textContent).toBe(
      en['device.review.agent'],
    )
    expect(container.textContent).toContain('Reports')
    expect(container.querySelector('[data-testid="project-picker"]')).toBeNull()
    expect(container.textContent).not.toContain('UntrustedSentinel')
    expect(container.textContent).not.toContain(en['device.can.cli.all'])
    const allow = namedButton(container, ALLOW)
    expect(describedText(container, allow)).toContain(
      en['device.can.agent.post'],
    )
    await React.act(async () => allow.click())
    expect(authClient.deviceApprove).toHaveBeenCalledWith(
      'AB12CD34',
      'project-1',
    )
    await React.act(async () => root.unmount())
  })

  test('a requested project that cannot be used offers only to stop', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const authClient = await import('~/lib/auth-client')
    vi.mocked(authClient.loadDeviceAgentApproval).mockResolvedValue({
      preset: 'agent',
      deviceName: 'UntrustedSentinel',
      projectSelector: 'Unavailable',
      fixedProject: null,
      fixedProjectError: true,
    })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})

    expect(container.textContent).toContain(
      en['device.agent_project_unavailable'],
    )
    expect(container.querySelector('[data-testid="project-picker"]')).toBeNull()
    expect(namedButton(container, YES)).toBeUndefined()
    expect(namedButton(container, ALLOW)).toBeUndefined()
    const deny = namedButton(container, en['device.stop'])
    await React.act(async () => deny.click())
    expect(authClient.deviceDeny).toHaveBeenCalledWith('AB12CD34')
    await React.act(async () => root.unmount())
  })

  test('syncs the displayed and verified code when the query code changes', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    deviceParams = new URLSearchParams('user_code=ef56-gh78')
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})

    expect(container.querySelector('input')?.value).toBe('EF56-GH78')
    expect(deviceVerifyMock).toHaveBeenLastCalledWith('EF56GH78')
    await React.act(async () => root.unmount())
  })

  test('does not decide the new query code before its verification completes', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    let resolveNextVerification!: (response: {
      data: { status: string }
    }) => void
    const nextVerification = new Promise<{ data: { status: string } }>(
      (resolve) => {
        resolveNextVerification = resolve
      },
    )
    deviceVerifyMock
      .mockResolvedValueOnce({ data: { status: 'pending' } })
      .mockReturnValueOnce(nextVerification)
    const authClient = await import('~/lib/auth-client')
    const deviceApproveMock = vi.mocked(authClient.deviceApprove)
    const deviceDenyMock = vi.mocked(authClient.deviceDeny)
    const container = document.createElement('div')
    const root = createRoot(container)
    let changeCode!: () => void

    function QueryChangeHarness() {
      const [changed, setChanged] = React.useState(false)
      changeCode = () => {
        deviceParams = new URLSearchParams('user_code=ef56-gh78')
        setChanged(true)
      }
      React.useLayoutEffect(() => {
        if (!changed) return
        for (const button of container.querySelectorAll('button')) {
          button.click()
        }
      }, [changed])
      return (
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />
      )
    }

    await React.act(async () => root.render(<QueryChangeHarness />))
    await React.act(async () => {})
    expect(namedButton(container, YES)).toBeDefined()
    deviceApproveMock.mockClear()
    deviceDenyMock.mockClear()

    await React.act(async () => changeCode())

    expect(deviceApproveMock).not.toHaveBeenCalled()
    expect(deviceDenyMock).not.toHaveBeenCalled()
    expect(container.querySelector('input')?.value).toBe('EF56-GH78')
    expect(deviceVerifyMock).toHaveBeenLastCalledWith('EF56GH78')

    resolveNextVerification({ data: { status: 'pending' } })
    await React.act(async () => {})
    await React.act(async () => root.unmount())
  })

  test('does not restore a ready state from an old verification result', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    let resolveOldVerification!: (response: {
      data: { status: string }
    }) => void
    let resolveCurrentVerification!: (response: {
      data: { status: string }
    }) => void
    const oldVerification = new Promise<{ data: { status: string } }>(
      (resolve) => {
        resolveOldVerification = resolve
      },
    )
    const currentVerification = new Promise<{ data: { status: string } }>(
      (resolve) => {
        resolveCurrentVerification = resolve
      },
    )
    deviceVerifyMock
      .mockReturnValueOnce(oldVerification)
      .mockReturnValueOnce(currentVerification)
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    expect(namedButton(container, YES)).toBeUndefined()

    deviceParams = new URLSearchParams('user_code=ef56-gh78')
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    resolveOldVerification({ data: { status: 'pending' } })
    await React.act(async () => {})
    expect(namedButton(container, YES)).toBeUndefined()

    resolveCurrentVerification({ data: { status: 'pending' } })
    await React.act(async () => {})
    expect(namedButton(container, YES)).toBeDefined()
    await React.act(async () => root.unmount())
  })

  test('query removal returns to idle without a missing-code alert', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const container = document.createElement('div')
    const root = createRoot(container)
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    deviceParams = new URLSearchParams()
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    const input = container.querySelector('input')!
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!
    await React.act(async () => {
      setter.call(input, 'AB12')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await React.act(async () => {
      setter.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(input.getAttribute('aria-invalid')).toBeNull()
    expect(deviceVerifyMock).toHaveBeenCalledTimes(1)
    await React.act(async () => root.unmount())
  })

  test('does not apply a stale approval result after the query code changes', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const authClient = await import('~/lib/auth-client')
    const deviceApproveMock = vi.mocked(authClient.deviceApprove)
    let resolveApproval!: (response: { data: { status: string } }) => void
    const approval = new Promise<{ data: { status: string } }>((resolve) => {
      resolveApproval = resolve
    })
    deviceApproveMock.mockReturnValue(approval)
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})
    expect(namedButton(container, YES)).toBeDefined()

    await confirmCode(container)
    await React.act(async () => {
      namedButton(container, ALLOW).click()
    })
    deviceParams = new URLSearchParams('user_code=ef56-gh78')
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})

    resolveApproval({ data: { status: 'approved' } })
    await React.act(async () => {})

    expect(container.querySelector('input')?.value).toBe('EF56-GH78')
    expect(namedButton(container, YES)).toBeDefined()
    expect(namedButton(container, NO)).toBeDefined()
    expect(container.textContent).not.toContain(en['device.result.approved'])
    await React.act(async () => root.unmount())
  })

  test('does not apply stale denial status or sign-in after the query code changes', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const authClient = await import('~/lib/auth-client')
    const deviceDenyMock = vi.mocked(authClient.deviceDeny)
    const signInMock = vi.mocked(authClient.signInToCurrentPage)
    let resolveDenial!: (response: { error: { status: number } }) => void
    const denial = new Promise<{ error: { status: number } }>((resolve) => {
      resolveDenial = resolve
    })
    deviceDenyMock.mockReturnValue(denial)
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})

    await React.act(async () => {
      namedButton(container, NO).click()
    })
    deviceParams = new URLSearchParams('user_code=ef56-gh78')
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})

    resolveDenial({ error: { status: 401 } })
    await React.act(async () => {})

    expect(container.querySelector('input')?.value).toBe('EF56-GH78')
    expect(namedButton(container, YES)).toBeDefined()
    expect(container.textContent).not.toContain('device.already_handled')
    expect(signInMock).not.toHaveBeenCalled()
    await React.act(async () => root.unmount())
  })

  test('does not apply a stale denial failure after the query code changes', async () => {
    deviceParams = new URLSearchParams('user_code=ab12-cd34')
    deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
    const authClient = await import('~/lib/auth-client')
    const deviceDenyMock = vi.mocked(authClient.deviceDeny)
    let rejectDenial!: (error: Error) => void
    const denial = new Promise<never>((_, reject) => {
      rejectDenial = reject
    })
    deviceDenyMock.mockReturnValue(denial)
    const container = document.createElement('div')
    const root = createRoot(container)

    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})

    await React.act(async () => {
      namedButton(container, NO).click()
    })
    deviceParams = new URLSearchParams('user_code=ef56-gh78')
    await React.act(async () =>
      root.render(
        <Device
          {...({ loaderData: { signedIn: true } } as Parameters<
            typeof Device
          >[0])}
        />,
      ),
    )
    await React.act(async () => {})

    rejectDenial(new Error('network failure'))
    await React.act(async () => {})

    expect(container.querySelector('input')?.value).toBe('EF56-GH78')
    expect(namedButton(container, YES)).toBeDefined()
    expect(namedButton(container, NO)).toBeDefined()
    expect(container.textContent).not.toContain(en['device.retry'])
    await React.act(async () => root.unmount())
  })
})

test.each([
  [
    en,
    ['Read and update', 'you assigned to it'],
    'even after you share or move it',
    ['Permanently delete', 'older versions', 'cannot be undone'],
  ],
  [
    ja,
    ['閲覧し、更新する', '割り当てたもの'],
    '共有や移動をしたあとも',
    ['完全に削除する', '古いバージョン', '元に戻せません'],
  ],
] as const)(
  'app consent names permanent deletion and ongoing access',
  (messages, facts, ongoing, deletion) => {
    const own = messages['device.can.app.own']
    for (const fact of [...facts, ongoing]) expect(own).toContain(fact)
    for (const fact of deletion)
      expect(messages['device.can.app.delete']).toContain(fact)
  },
)

test('consent names the settings page that revokes it', () => {
  expect(ja['device.can.revoke']).toContain(
    `設定の「${ja['settings.connections']}」`,
  )
  expect(en['device.can.revoke']).toContain(en['settings.connections'])
})
