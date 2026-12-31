import type { ReactNode } from 'react'
import { cn } from '@artifactshare/ui/utils'
import { Link } from 'react-router'
import { PublicHeader } from '~/components/app/public-header'
import { GuideMain, GuideProse, GuideShell } from '~/components/app/guide-shell'
import {
  sliceTrustedHtml,
  type TrustedHtml,
} from '@artifactshare/viewer-kit/trusted-html'
import type { Locale } from '~/i18n/messages'
import { PublicFooter } from '~/components/app/public-footer'
import { useT } from '~/hooks/use-t'
import { withLang } from '~/lib/connect-link'
import { GuideHtmlWithFreshness } from './guide-freshness'
import { guideStepLinkClassName } from './guide-styles'
import { GuideRail, GuideTocMobile, type GuideTocItem } from './guide-toc'

const stackedTablesClassName = cn(
  '[&_td:first-child]:text-foreground [&_td:first-child]:font-semibold',
  'max-sm:[&_table]:block max-sm:[&_tbody]:block max-sm:[&_thead]:block',
  'max-sm:[&_tr]:border-border max-sm:[&_tr]:grid max-sm:[&_tr]:gap-x-3 max-sm:[&_tr]:gap-y-1 max-sm:[&_tr]:border-b max-sm:[&_tr]:py-3',
  'max-sm:[&_tr:has(>:nth-child(3))]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]',
  'max-sm:[&_tr>:first-child]:col-span-full max-sm:[&_tr>:first-child]:min-w-0',
  'max-sm:[&_td]:border-0 max-sm:[&_td]:p-0 max-sm:[&_th]:border-0 max-sm:[&_th]:p-0',
  'max-sm:[&_thead:not(:has(th:nth-child(3)))]:sr-only',
)

export function GuideStaticPage({
  html,
  locale,
  verifiedDate,
  toc,
  stackTables = false,
  children,
}: {
  html: TrustedHtml
  locale: Locale
  verifiedDate?: string
  toc?: GuideTocItem[]
  stackTables?: boolean
  children?: ReactNode
}) {
  const { t } = useT()
  const prose = (
    <GuideProse
      data-toc-headings
      className={stackTables ? stackedTablesClassName : undefined}
    >
      {verifiedDate ? (
        <GuideHtmlWithFreshness
          html={html}
          freshness={{ kind: 'verified', locale, verifiedDate }}
        >
          {toc ? (
            <GuideTocMobile items={toc} title={t('guide.onThisPage')} />
          ) : null}
        </GuideHtmlWithFreshness>
      ) : toc ? (
        <HtmlWithTocBeforeFirstSection html={html}>
          <GuideTocMobile items={toc} title={t('guide.onThisPage')} />
        </HtmlWithTocBeforeFirstSection>
      ) : (
        <div dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </GuideProse>
  )
  return (
    <>
      <PublicHeader />
      {toc ? (
        <GuideShell>
          <GuideMain>
            {verifiedDate ? (
              <p className="m-0 mb-4 text-sm">
                <Link
                  to={withLang('/guides', locale)}
                  className={guideStepLinkClassName}
                >
                  {t('lp.nav.guides')}
                </Link>
              </p>
            ) : null}
            {prose}
            {children}
          </GuideMain>
          <GuideRail items={toc} title={t('guide.onThisPage')} />
        </GuideShell>
      ) : (
        <GuideShell prose>
          {prose}
          {children}
        </GuideShell>
      )}
      <PublicFooter />
    </>
  )
}

function HtmlWithTocBeforeFirstSection({
  html,
  children,
}: {
  html: TrustedHtml
  children: ReactNode
}) {
  const firstSection = html.indexOf('<h2')
  return (
    <>
      <div
        // react-doctor-disable-next-line react-doctor/dangerous-html-sink -- rendered from Markdown files in this repository
        dangerouslySetInnerHTML={{
          __html: sliceTrustedHtml(html, 0, firstSection),
        }}
      />
      {children}
      <div
        // react-doctor-disable-next-line react-doctor/dangerous-html-sink -- rendered from Markdown files in this repository
        dangerouslySetInnerHTML={{
          __html: sliceTrustedHtml(html, firstSection),
        }}
      />
    </>
  )
}
