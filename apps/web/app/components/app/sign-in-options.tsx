import { latestViewerHash, viewerReturnPath } from '~/lib/viewer-hash'
import { Stack } from '~/components/layout/stack'
import { authProviderButtonClassName } from './auth-styles'
import { GoogleMark } from './google-mark'
import { MicrosoftMark } from './microsoft-mark'
import { LastUsedBadge } from './last-used-badge'
import { Button } from '@artifactshare/ui/button'
import { CircleNotchIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { useRouteLoaderData } from 'react-router'
import { useEventListener } from '~/hooks/use-event-listener'
import { useT } from '~/hooks/use-t'
import { signIn } from '~/lib/auth-client'
import { ANALYTICS_EVENTS, ANALYTICS_PARAMS } from '~/lib/analytics/events'
import { trackEvent } from '~/lib/analytics/track.client'
import { captureAuthAttempt } from '~/lib/analytics/auth-attempt.client'

export function SignInOptions({
  callbackURL,
  includeViewerHash = false,
  disabled,
  regressionPrimary,
  errorCallbackURL,
}: {
  callbackURL?: string
  includeViewerHash?: boolean
  disabled?: boolean
  regressionPrimary?: string
  errorCallbackURL?: string
}) {
  const { t } = useT()
  const [pending, setPending] = useState<'google' | 'microsoft' | null>(null)
  const [failed, setFailed] = useState(false)
  useEventListener('window', 'pageshow', (event) => {
    if (event.persisted) setPending(null)
  })
  const root = useRouteLoaderData<{
    analyticsConsent?: { shouldLoadAnalytics: boolean }
  }>('root')

  const resolveCallback = () =>
    callbackURL ??
    (typeof window !== 'undefined'
      ? window.location.pathname + window.location.search
      : '/')

  const startSignIn = (provider: 'google' | 'microsoft') => {
    if (pending) return
    const callback = includeViewerHash
      ? viewerReturnPath(resolveCallback(), latestViewerHash())
      : resolveCallback()
    trackEvent(ANALYTICS_EVENTS.signUpStart, {
      [ANALYTICS_PARAMS.method]: provider,
    })
    captureAuthAttempt({
      method: provider,
      callbackURL: callback,
      shouldLoadAnalytics: root?.analyticsConsent?.shouldLoadAnalytics ?? false,
    })
    setPending(provider)
    setFailed(false)
    const fail = () => {
      setPending(null)
      setFailed(true)
    }
    void signIn
      .social({
        provider,
        callbackURL: callback,
        // On failure better-auth redirects here (else its own /api/auth/error,
        // which in prod bounces to the landing page) and appends ?error= / &error=.
        errorCallbackURL:
          errorCallbackURL ?? `/sign-in?next=${encodeURIComponent(callback)}`,
      })
      .then((result) => {
        if (result?.error) fail()
      }, fail)
  }
  const providerState = (provider: 'google' | 'microsoft') =>
    pending === provider
      ? { 'aria-disabled': true, 'aria-busy': true }
      : { disabled: disabled || pending !== null }
  const spinner = (
    <CircleNotchIcon
      className="size-4 motion-safe:animate-spin motion-safe:[animation-duration:var(--anim-spin-duration)]"
      aria-hidden="true"
    />
  )

  return (
    <Stack gap="2">
      <Button
        type="button"
        variant="outline"
        className={authProviderButtonClassName}
        onClick={() => startSignIn('google')}
        {...providerState('google')}
        data-regression-primary={regressionPrimary}
      >
        {pending === 'google' ? spinner : <GoogleMark />}
        <span>
          {t(pending === 'google' ? 'signin.redirecting.google' : 'lp.cta')}
        </span>
        <LastUsedBadge method="google" />
      </Button>
      <Button
        type="button"
        variant="outline"
        className={authProviderButtonClassName}
        onClick={() => startSignIn('microsoft')}
        {...providerState('microsoft')}
      >
        {pending === 'microsoft' ? spinner : <MicrosoftMark />}
        <span>
          {t(
            pending === 'microsoft'
              ? 'signin.redirecting.microsoft'
              : 'signin.ms.cta',
          )}
        </span>
        <LastUsedBadge method="microsoft" />
      </Button>
      {failed ? (
        <p role="alert" className="text-destructive m-0 text-sm">
          {t('signin.error.generic')}
        </p>
      ) : null}
    </Stack>
  )
}
