import {
  GuideHomeLink,
  GuideProse,
  GuideShell,
  GuideTopbar,
} from '~/components/app/guide-shell'
import type { TrustedHtml } from '@artifactshare/viewer-kit/trusted-html'
import { useT } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'
import {
  getPublicGuideVerifiedDate,
  PUBLIC_GUIDE_KEYS,
  type PublicGuideKey,
} from '~/lib/public-guide-freshness'
import { PublicFooter } from '~/components/app/public-footer'
import { GuideHtmlWithFreshness } from './guide-freshness'

// A guide carries its last-verified date; a legal document does not. Adding a
// guide here is one row, and the type keeps every path accounted for.
const FRESHNESS_KEYS = {
  '/privacy': null,
  '/terms': null,
  '/tokushoho': null,
  '/guides/workspace-owner': PUBLIC_GUIDE_KEYS.workspaceOwner,
  '/guides/workspace-admin': PUBLIC_GUIDE_KEYS.workspaceAdmin,
  '/guides/link-sharing': PUBLIC_GUIDE_KEYS.linkSharing,
  '/guides/search': PUBLIC_GUIDE_KEYS.search,
  '/guides/bots': PUBLIC_GUIDE_KEYS.bots,
} as const satisfies Record<string, PublicGuideKey | null>

export function GuideStaticPage({
  html,
  locale,
  path,
}: {
  html: TrustedHtml
  locale: Locale
  path: keyof typeof FRESHNESS_KEYS
}) {
  const { t } = useT()
  const freshnessKey = FRESHNESS_KEYS[path]
  return (
    <>
      <GuideTopbar>
        <GuideHomeLink homeLabel={t('vw.homeLink')} />
      </GuideTopbar>
      <GuideShell prose>
        <GuideProse>
          {freshnessKey ? (
            <GuideHtmlWithFreshness
              html={html}
              freshness={{
                kind: 'verified',
                locale,
                verifiedDate: getPublicGuideVerifiedDate(freshnessKey),
              }}
            />
          ) : (
            <div dangerouslySetInnerHTML={{ __html: html }} />
          )}
        </GuideProse>
      </GuideShell>
      <PublicFooter />
    </>
  )
}
