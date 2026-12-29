import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { describe, expect, test, vi } from 'vitest'
import SignIn from './sign-in'

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  signInOptionsProps: [] as Array<Record<string, unknown>>,
}))

vi.mock('react-router', () => ({
  useSearchParams: () => [mocks.params],
  useRouteLoaderData: () => ({}),
}))
vi.mock('~/lib/auth-client', () => ({
  sendSignInOtp: vi.fn(),
  signInWithOtp: vi.fn(),
}))
vi.mock('~/components/app/public-footer', () => ({
  PublicFooter: ({ variant }: { variant?: string }) => (
    <footer data-slot="public-footer" data-variant={variant} />
  ),
}))
vi.mock('~/components/app/auth-card', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('~/components/app/auth-card')>()

  return {
    AuthCard: ({
      children,
      footer,
      title,
      sub,
    }: {
      children: ReactNode
      footer: ReactNode
      title: ReactNode
      sub: ReactNode
    }) => (
      <section>
        <h1>{title}</h1>
        <p>{sub}</p>
        {children}
        {footer}
      </section>
    ),
    AuthAlert: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    AuthDivider: ({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    ),
    AuthFootnote: ({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    ),
    AuthFormStack: ({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    ),
    AuthHint: ({ children }: { children: ReactNode }) => <p>{children}</p>,
    AuthMaintenanceNotice: () => null,
    AuthProviders: actual.AuthProviders,
    AuthLinksRow: ({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    ),
  }
})
vi.mock('~/components/app/sign-in-options', () => ({
  SignInOptions: (props: Record<string, unknown>) => {
    mocks.signInOptionsProps.push(props)
    return <div data-slot="sign-in-options" />
  },
}))
vi.mock('~/components/app/last-used-badge', () => ({
  LastUsedBadge: () => null,
}))
vi.mock('@artifactshare/ui/button', () => ({
  Button: ({ children }: { children: ReactNode }) => (
    <button>{children}</button>
  ),
}))
vi.mock('@artifactshare/ui/field', () => ({
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldError: () => null,
  FieldLabel: ({ children }: { children: ReactNode }) => (
    <label>{children}</label>
  ),
}))
vi.mock('@artifactshare/ui/input', () => ({
  Input: (props: Record<string, unknown>) => <input {...props} />,
}))

describe('/sign-in', () => {
  test.beforeEach(() => {
    mocks.params = new URLSearchParams()
    mocks.signInOptionsProps = []
  })

  test('renders the minimal public footer', () => {
    const html = renderToStaticMarkup(<SignIn />)
    expect(html).toContain('data-slot="public-footer" data-variant="minimal"')
  })

  test('shows providers first by default', () => {
    const html = renderToStaticMarkup(<SignIn />)
    expect(html).toContain('Sign in')
    expect(html).toContain('Sign in with email')
    expect(html).not.toContain('placeholder="Email address"')
    expect(html).toMatch(
      /<div class="mt-5"><div data-slot="sign-in-options"><\/div><\/div>/,
    )
  })

  test('shows upload context and preserves it for provider errors', () => {
    mocks.params = new URLSearchParams('intent=upload&next=%2F%3Fupload%3D1')
    const html = renderToStaticMarkup(<SignIn />)
    expect(html).toContain('Upload from your browser')
    expect(mocks.signInOptionsProps).toContainEqual(
      expect.objectContaining({
        callbackURL: '/?upload=1',
        errorCallbackURL: '/sign-in?intent=upload&next=%2F%3Fupload%3D1',
      }),
    )
  })

  test('opens email when it was explicitly selected', () => {
    mocks.params = new URLSearchParams('method=email')
    const html = renderToStaticMarkup(<SignIn />)
    expect(html).toContain('placeholder="Email address"')
    expect(html).toContain('Back to Google or Microsoft')
    expect(mocks.signInOptionsProps).toHaveLength(0)
  })

  test('renders the email step as a Conform form without an initial error', () => {
    mocks.params = new URLSearchParams('method=email')
    const html = renderToStaticMarkup(<SignIn />)
    expect(html).toContain('<form id="signin-email-form"')
    expect(html).toMatch(/<input id="signin-email"[^>]*name="email"/)
    expect(html).not.toContain('aria-invalid')
    expect(html).not.toContain('readOnly')
  })

  test('keeps the existing OAuth error callback behavior', () => {
    mocks.params = new URLSearchParams('client_id=client&sig=signature')
    renderToStaticMarkup(<SignIn />)
    expect(mocks.signInOptionsProps).toContainEqual(
      expect.objectContaining({ errorCallbackURL: undefined }),
    )
  })
})
