import { useLayoutEffect, useRef } from 'react'
import { Link, useFetcher, useRouteLoaderData } from 'react-router'
import { Alert, AlertDescription } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import type { AnalyticsConsentResolution } from '~/lib/analytics-consent'
import { withLang } from '~/lib/connect-link'
import { cn } from '@artifactshare/ui/utils'
import { useAnalyticsConsent } from './analytics-consent-provider'

export function AnalyticsConsentBanner() {
  const { t, locale } = useT()
  const rootData = useRouteLoaderData<{
    analyticsConsent?: AnalyticsConsentResolution
    linkDomain?: boolean
    appOrigin?: string
  }>('root')
  const { manualOpen, commentPanelOpen, closeBanner, returnFocus } =
    useAnalyticsConsent()
  const fetcher = useFetcher()
  const bannerRef = useRef<HTMLDivElement>(null)
  const visible =
    (rootData?.analyticsConsent?.showBanner ?? false) || manualOpen
  const submitting = fetcher.state !== 'idle'
  const privacyPath = withLang('/privacy', locale)

  useLayoutEffect(() => {
    const element = bannerRef.current
    if (!element) return
    const updateHeight = () => {
      document.documentElement.style.setProperty(
        '--consent-banner-height',
        `${element.offsetHeight}px`,
      )
    }
    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(element)
    return () => {
      observer.disconnect()
      document.documentElement.style.setProperty(
        '--consent-banner-height',
        '0px',
      )
    }
  }, [commentPanelOpen, visible])

  if (!visible) return null

  const decide = async (consent: 'granted' | 'denied') => {
    await fetcher.submit(
      { consent },
      { method: 'POST', action: '/set-analytics-consent' },
    )
    closeBanner()
    returnFocus()
  }

  return (
    <div
      ref={bannerRef}
      className={cn(
        'pointer-events-none fixed inset-x-0 bottom-0 z-[var(--z-consent-banner)] p-3 [view-transition-name:consent-banner]',
        commentPanelOpen && 'max-sheet:hidden',
      )}
    >
      <Alert
        data-analytics-consent-banner
        role="region"
        aria-label={t('analyticsConsent.banner.aria')}
        className="pointer-events-auto mx-auto flex max-w-3xl flex-col gap-3 shadow-[var(--shadow-lg)] sm:flex-row sm:items-center"
      >
        <AlertDescription className="flex-1">
          {t('analyticsConsent.banner.body')}{' '}
          {rootData?.linkDomain && rootData.appOrigin ? (
            <a
              href={new URL(privacyPath, rootData.appOrigin).toString()}
              target="_blank"
              rel="noreferrer"
              className="text-link hover:text-link-hover"
            >
              {t('analyticsConsent.banner.privacyLink')}
            </a>
          ) : (
            <Link to={privacyPath} className="text-link hover:text-link-hover">
              {t('analyticsConsent.banner.privacyLink')}
            </Link>
          )}
        </AlertDescription>
        <div className="flex shrink-0 gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={submitting}
            onClick={() => void decide('denied')}
          >
            {t('analyticsConsent.banner.decline')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={submitting}
            onClick={() => void decide('granted')}
          >
            {t('analyticsConsent.banner.accept')}
          </Button>
        </div>
      </Alert>
    </div>
  )
}
