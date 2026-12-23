import type { ReactNode } from 'react'
import { PublicHeader } from '~/components/app/public-header'
import { GuideProse, GuideShell } from '~/components/app/guide-shell'
import type { TrustedHtml } from '@artifactshare/viewer-kit/trusted-html'
import type { Locale } from '~/i18n/messages'
import { PublicFooter } from '~/components/app/public-footer'
import { GuideHtmlWithFreshness } from './guide-freshness'

export function GuideStaticPage({
  html,
  locale,
  verifiedDate,
  children,
}: {
  html: TrustedHtml
  locale: Locale
  verifiedDate?: string
  children?: ReactNode
}) {
  return (
    <>
      <PublicHeader />
      <GuideShell prose>
        <GuideProse>
          {verifiedDate ? (
            <GuideHtmlWithFreshness
              html={html}
              freshness={{ kind: 'verified', locale, verifiedDate }}
            />
          ) : (
            <div dangerouslySetInnerHTML={{ __html: html }} />
          )}
        </GuideProse>
        {children}
      </GuideShell>
      <PublicFooter />
    </>
  )
}
