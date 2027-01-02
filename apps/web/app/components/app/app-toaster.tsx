import type { ComponentProps } from 'react'
import { Toaster } from '@artifactshare/ui/sonner'
import { useAnalyticsConsent } from '~/components/app/analytics-consent-provider'
import { DEFAULT_LOCALE, type Locale } from '~/i18n/messages'
import { bindI18n } from '~/lib/i18n'

export function AppToaster({
  locale = DEFAULT_LOCALE,
  ...props
}: Omit<ComponentProps<typeof Toaster>, 'closeLabel'> & { locale?: Locale }) {
  const { commentPanelOpen } = useAnalyticsConsent()
  const { t } = bindI18n(locale)
  return (
    <Toaster
      closeLabel={t('toast.close')}
      className="max-sheet:[--comment-panel-toast-bottom:calc(var(--height-comment-panel-sheet)+var(--spacing-3))] [--comment-panel-toast-bottom:var(--spacing-6)] [view-transition-name:toaster]"
      {...(commentPanelOpen
        ? {
            offset: { bottom: 'var(--comment-panel-toast-bottom)' },
            mobileOffset: { bottom: 'var(--comment-panel-toast-bottom)' },
          }
        : {})}
      {...props}
    />
  )
}
