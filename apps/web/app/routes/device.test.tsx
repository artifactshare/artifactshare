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
vi.mock('~/components/app/consent-panel', () => ({
  ConsentActions: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ConsentErrorAlert: ({
    id,
    children,
  }: {
    id?: string
    children: ReactNode
  }) => (
    <div role="alert" id={id}>
      {children}
    </div>
  ),
  ConsentStatusText: ({
    ref,
    tabIndex,
    children,
  }: {
    ref?: React.Ref<HTMLParagraphElement>
    tabIndex?: number
    children?: ReactNode
  }) => (
    <p role="status" ref={ref} tabIndex={tabIndex}>
      {children}
    </p>
  ),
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
vi.mock('~/components/layout/inline', () => ({
  Inline: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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

function held(button: Element) {
  return button.getAttribute('aria-disabled') === 'true'
}

function checked(checkbox: Element) {
  return checkbox.getAttribute('aria-checked') === 'true'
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

  test('prefilled confirmation toggles approval and resets on edits and query navigation', async () => {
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
    const approve = () =>
      Array.from(container.querySelectorAll('button')).find(
        (b) => buttonLabel(b) === 'Approve',
      )!
    const confirmation = () =>
      container.querySelector<HTMLInputElement>('#device-code-confirmation')!
    try {
      await render()
      expect(container.textContent).toContain(en['device.approval_warning'])
      expect(container.textContent).toContain(
        en['device.unrestricted_disclosure'],
      )
      expect(container.textContent).not.toContain('UntrustedSentinel')
      expect(checked(confirmation())).toBe(false)
      expect(held(approve())).toBe(true)
      expect(approve().getAttribute('aria-describedby')).toBe(
        'device-approval-warning device-unrestricted-disclosure',
      )
      await React.act(async () => confirmation().click())
      expect(held(approve())).toBe(false)
      await React.act(async () => confirmation().click())
      expect(held(approve())).toBe(true)
      await React.act(async () => confirmation().click())
      deviceParams = new URLSearchParams('user_code=ef56-gh78')
      await render()
      expect(checked(confirmation())).toBe(false)
      expect(held(approve())).toBe(true)
      await React.act(async () => confirmation().click())
      deviceParams = new URLSearchParams('user_code=ab12-cd34')
      await render()
      expect(checked(confirmation())).toBe(false)
      await React.act(async () => confirmation().click())
      const input = container.querySelector<HTMLInputElement>('#device-code')!
      await React.act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )!.set!.call(input, 'EF56GH78')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(confirmation()).toBeNull()
      expect(held(approve())).toBe(false)
      await React.act(async () => approve().click())
      expect(auth.deviceApprove).toHaveBeenCalledWith('EF56GH78', undefined)
    } finally {
      await React.act(async () => root.unmount())
    }
  })

  test.each(['ab12-cd3', 'AB12CD34', 'AB12CD34Z', ' ab12-cd34-z '])(
    'editing query prefill %s into the same complete code still requires confirmation',
    async (prefill) => {
      deviceParams = new URLSearchParams({ user_code: prefill })
      deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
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
        const auth = await import('~/lib/auth-client')
        const initialConfirmation = container.querySelector<HTMLInputElement>(
          '#device-code-confirmation',
        )
        if (initialConfirmation) {
          await React.act(async () => initialConfirmation.click())
          expect(checked(initialConfirmation)).toBe(true)
        }
        const input = container.querySelector<HTMLInputElement>('#device-code')!
        await React.act(async () => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            'value',
          )!.set!.call(input, 'ab12cd34')
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        const confirmation = container.querySelector<HTMLInputElement>(
          '#device-code-confirmation',
        )!
        expect(confirmation).not.toBeNull()
        expect(checked(confirmation)).toBe(false)
        const approve = namedButton(container, 'Approve')
        expect(held(approve)).toBe(true)
        await React.act(async () => approve.click())
        expect(auth.deviceApprove).not.toHaveBeenCalled()
        await React.act(async () => confirmation.click())
        expect(held(approve)).toBe(false)
        await React.act(async () => approve.click())
        expect(auth.deviceApprove).toHaveBeenCalledWith('AB12CD34', undefined)
        expect(deviceVerifyMock).toHaveBeenCalledTimes(1)
      } finally {
        await React.act(async () => root.unmount())
      }
    },
  )

  test.each(['ab12-cd34', 'AB12CD34Z', ' ab12-cd34-z '])(
    'prefilled unrestricted approval %s submits the normalized code only after confirmation',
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
        const approve = namedButton(container, 'Approve')
        expect(
          container.querySelector<HTMLInputElement>('#device-code')!.value,
        ).toBe('AB12-CD34')
        expect(deviceVerifyMock).toHaveBeenCalledWith('AB12CD34')
        expect(held(approve)).toBe(true)
        expect(
          checked(container.querySelector('#device-code-confirmation')!),
        ).toBe(false)
        await React.act(async () => approve.click())
        expect(auth.deviceApprove).not.toHaveBeenCalled()
        await React.act(async () =>
          container
            .querySelector<HTMLInputElement>('#device-code-confirmation')!
            .click(),
        )
        await React.act(async () => approve.click())
        expect(auth.deviceApprove).toHaveBeenCalledWith('AB12CD34', undefined)
        expect(container.textContent).toContain(en['device.result.approved'])
        expect(container.textContent).toContain(en['device.result.body'])
        expect(container.textContent).not.toContain(
          en['device.approval_warning'],
        )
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
        expect(container.textContent).toContain(en['device.approval_warning'])
        expect(
          container.textContent?.includes(en['device.unrestricted_disclosure']),
        ).toBe(preset === 'unrestricted')
        if (preset === 'publisher') {
          expect(container.querySelector('blockquote')?.textContent).toBe(
            'UntrustedSentinel',
          )
          expect(container.textContent).toContain(
            'The requesting client supplies this name.',
          )
        } else {
          expect(container.textContent).not.toContain('UntrustedSentinel')
        }
        const buttons = Array.from(container.querySelectorAll('button'))
        const approve = buttons.find((b) => buttonLabel(b) === 'Approve')!
        for (const id of approve.getAttribute('aria-describedby')!.split(' ')) {
          expect(container.querySelector(`#${id}`)?.textContent).toBeTruthy()
        }
        const deny = buttons.find((b) => buttonLabel(b) === 'Deny')!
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
      await React.act(async () =>
        container
          .querySelector<HTMLButtonElement>('#device-code-confirmation')!
          .click(),
      )
      const approve = Array.from(container.querySelectorAll('button')).find(
        (b) => buttonLabel(b) === 'Approve',
      )!
      expect(held(approve)).toBe(false)
      await React.act(async () => approve.click())
      expect(container.textContent).toContain(
        'Could not save your choice. Please try again.',
      )
      expect(container.textContent).toContain('Reports')
      expect(container.textContent).not.toContain('Approval code expired')
      expect(container.textContent).not.toContain(en['device.result.approved'])
      expect(held(namedButton(container, 'Approve'))).toBe(true)
      expect(
        checked(container.querySelector('#device-code-confirmation')!),
      ).toBe(true)
    } finally {
      await React.act(async () => root.unmount())
    }
  })

  test.each([
    ['expired', { error: { status: 410 } }, 'Approval code expired'],
    [
      'handled',
      { data: { status: 'already_handled' } },
      'Approval code already used',
    ],
    [
      'pending',
      { data: { status: 'pending' } },
      'Unable to verify this request',
    ],
    [
      'unavailable',
      { error: { status: 500 } },
      'Unable to verify this request',
    ],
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
        expect(container.textContent).not.toContain('Approve')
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
        const confirm = container.querySelector<HTMLButtonElement>(
          '#device-code-confirmation',
        )!
        await React.act(async () => confirm.click())
        const approve = Array.from(container.querySelectorAll('button')).find(
          (b) => buttonLabel(b) === 'Approve',
        )!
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
            ? 'Approval code expired'
            : fault === 'unknown'
              ? en['device.code.notFound']
              : fault === 'handled'
                ? 'Approval code already used'
                : 'Unable to verify this request'
        expect(container.textContent).toContain(message)
        expect(container.textContent).not.toContain(
          en['device.result.approved'],
        )
        expect(container.textContent).not.toContain('Approve')
        await render('reload')
        expect(container.textContent).toContain(message)
        expect(container.textContent).not.toContain('Approve')
        deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
        vi.mocked(auth.loadDeviceAgentApproval).mockResolvedValue(approval)
        await render('recovered')
        expect(container.textContent).toContain(
          en['device.publisher.capability'],
        )
        expect(held(namedButton(container, 'Approve'))).toBe(true)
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
              'Check that the code matches the one in your terminal or app.',
              'To publish from there, sign in with Google or Microsoft.',
              'Email-code sign-in is for viewing and commenting on shared files.',
            ]
          : [
              '端末かアプリに表示されたコードと一致することを確認してください。',
              'そこから投稿するには Google または Microsoft でログインしてください。',
              'メールコードでのログインは、共有ファイルの閲覧とコメント用です。',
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
    const own = render(false)
    expect(own).toContain('dana@acme.example')
    expect(own).toContain('Workspace: acme.example')
    expect(own).toContain('<input')
    const other = render(true)
    expect(other).toContain('dana@acme.example')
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
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(input, 'ab12-cd34')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await React.act(async () => {})

    expect(deviceVerifyMock).toHaveBeenCalledWith('AB12CD34')
    expect(container.textContent).toContain(en['device.approval_warning'])
    expect(container.textContent).toContain(
      en['device.unrestricted_disclosure'],
    )
    expect(container.querySelector('#device-code-confirmation')).toBeNull()
    const approve = namedButton(container, 'Approve')
    expect(held(approve)).toBe(false)
    await React.act(async () => approve.click())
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
      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )!.set!
        setter.call(input, code)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await React.act(async () => {})
      expect(deviceVerifyMock).not.toHaveBeenCalled()
      expect(container.textContent).not.toContain(en['device.approval_warning'])
      expect(container.textContent).not.toContain(
        en['device.unrestricted_disclosure'],
      )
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

  test.each([
    { clients: [] },
    { clients: [{ id: 'client1', name: 'Other dashboard' }] },
  ])(
    'publisher defaults to create-new only without existing clients: %j',
    async ({ clients }) => {
      deviceParams = new URLSearchParams('user_code=ab12-cd34')
      deviceVerifyMock.mockResolvedValue({ data: { status: 'pending' } })
      const authClient = await import('~/lib/auth-client')
      vi.mocked(authClient.loadDeviceAgentApproval).mockResolvedValue({
        preset: 'publisher',
        requestedName: 'Employee dashboard',
        clients,
      })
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
        const approve = Array.from(container.querySelectorAll('button')).find(
          (button) => buttonLabel(button) === 'Approve',
        )!
        expect(held(approve)).toBe(true)
        expect(approve.getAttribute('aria-describedby')).toBe(
          'device-approval-warning',
        )
        expect(container.textContent).toContain(en['device.approval_warning'])
        expect(container.textContent).not.toContain(
          en['device.unrestricted_disclosure'],
        )
        await React.act(async () =>
          container
            .querySelector<HTMLInputElement>('#device-code-confirmation')!
            .click(),
        )
        expect(held(approve)).toBe(clients.length > 0)
        expect(
          container.textContent?.includes(en['device.publisher.nameHelp']),
        ).toBe(clients.length > 0)
        expect(container.textContent?.includes('(none yet)')).toBe(
          clients.length === 0,
        )
        const name = container.querySelector('blockquote')!
        expect(name.textContent).toBe('Employee dashboard')
        expect(name.getAttribute('aria-labelledby')).toBe(
          'publisher-name-label',
        )
        expect(container.textContent).toContain(
          'The requesting client supplies this name.',
        )
      } finally {
        await React.act(async () => root.unmount())
      }
    },
  )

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
    await React.act(async () => {})

    expect(container.textContent).toContain('Reports')
    expect(container.querySelector('[data-testid="project-picker"]')).toBeNull()
    const approve = Array.from(container.querySelectorAll('button')).find(
      (button) => buttonLabel(button) === 'Approve',
    )!
    expect(held(approve)).toBe(true)
    expect(approve.getAttribute('aria-describedby')).toBe(
      'device-approval-warning agent-project-consequence',
    )
    expect(container.textContent).not.toContain('UntrustedSentinel')
    expect(container.textContent).not.toContain(
      en['device.unrestricted_disclosure'],
    )
    await React.act(async () =>
      container
        .querySelector<HTMLInputElement>('#device-code-confirmation')!
        .click(),
    )
    await React.act(async () => approve.click())
    expect(authClient.deviceApprove).toHaveBeenCalledWith(
      'AB12CD34',
      'project-1',
    )
    await React.act(async () => root.unmount())
  })

  test('uses one disabled fixed-project error without falling back to the picker', async () => {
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
    const approve = Array.from(container.querySelectorAll('button')).find(
      (button) => buttonLabel(button) === 'Approve',
    )!
    expect(held(approve)).toBe(true)
    expect(container.querySelector('#device-code-confirmation')).toBeNull()
    expect(container.textContent).toContain(en['device.approval_warning'])
    expect(approve.getAttribute('aria-describedby')).toBe(
      'device-approval-warning agent-project-error',
    )
    expect(container.querySelector('#agent-project-error')?.textContent).toBe(
      en['device.agent_project_unavailable'],
    )
    const deny = Array.from(container.querySelectorAll('button')).find(
      (button) => buttonLabel(button) === 'Deny',
    )!
    expect(held(deny)).toBe(false)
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
    expect(container.textContent).toContain('Approve')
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
    expect(container.textContent).not.toContain('Approve')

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
    expect(container.textContent).not.toContain('Approve')

    resolveCurrentVerification({ data: { status: 'pending' } })
    await React.act(async () => {})
    expect(container.textContent).toContain('Approve')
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
    expect(container.textContent).toContain('Approve')

    await React.act(async () =>
      container
        .querySelector<HTMLInputElement>('#device-code-confirmation')!
        .click(),
    )
    await React.act(async () => {
      namedButton(container, 'Approve').click()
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
    expect(namedButton(container, 'Approve')).toBeDefined()
    expect(namedButton(container, 'Deny')).toBeDefined()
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
      namedButton(container, 'Deny').click()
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
    expect(container.textContent).toContain('Approve')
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
      namedButton(container, 'Deny').click()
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
    expect(namedButton(container, 'Approve')).toBeDefined()
    expect(namedButton(container, 'Deny')).toBeDefined()
    expect(container.textContent).not.toContain(
      'Could not save your choice. Please try again.',
    )
    await React.act(async () => root.unmount())
  })
})

test.each([
  [
    'en',
    en,
    'read, download and update files and sites',
    'Access continues after you share or move them',
  ],
  [
    'ja',
    ja,
    '確認、ダウンロード、更新、削除、古いバージョンの削除',
    '同じワークスペース内で共有や移動をしたあとも',
  ],
] as const)(
  'publisher consent explains ongoing access without API vocabulary in %s',
  (_locale, messages, download, ongoing) => {
    expect(messages['device.publisher.capability']).toContain(download)
    expect(messages['device.publisher.capability']).toContain(ongoing)
    expect(messages['device.publisher.duplicate']).not.toContain('device_name')
    expect(messages['device.publisher.nameHelp']).not.toContain('device_name')
  },
)

test('Japanese unrestricted disclosure uses the settings session and revocation terms', () => {
  expect(ja['device.unrestricted_disclosure']).toContain(
    `設定の「${ja['settings.connections']}」でセッションを失効させるまで`,
  )
})

test.each([en, ja])(
  'approval safety copy is present in both locales',
  (messages) => {
    for (const key of [
      'device.approval_warning',
      'device.unrestricted_disclosure',
      'device.code_confirmation',
    ] as const)
      expect(messages[key].length).toBeGreaterThan(20)
  },
)
