import { ArrowRightIcon } from '@phosphor-icons/react'
import { Link } from 'react-router'
import { PublicFooter } from '~/components/app/public-footer'
import { PublicHeader } from '~/components/app/public-header'
import { GuideShell } from '~/components/app/guide-shell'
import {
  guideChoiceBodyClassName,
  guideChoiceItemSurfaceClassName,
  guideFocusRingRoundedClassName,
  guideHeroClassName,
  guideLeadClassName,
} from '~/components/app/guide-styles'
import type { Locale } from '~/i18n/messages'
import { withLang } from '~/lib/connect-link'
import { guidesHubContent } from '~/lib/guides-hub-content'
import { cn } from '@artifactshare/ui/utils'

const groupHeadingClassName = 'm-0 mb-3 text-lg font-semibold tracking-normal'

export function GuidesHubPage({ locale }: { locale: Locale }) {
  const content = guidesHubContent(locale)
  return (
    <>
      <PublicHeader />
      <GuideShell prose className="max-w-guide-shell-max">
        <header className={cn(guideHeroClassName, 'mb-8')}>
          <h1>{content.title}</h1>
          <p className={guideLeadClassName}>{content.lead}</p>
        </header>
        <section aria-labelledby="guides-start">
          <h2 id="guides-start" className={groupHeadingClassName}>
            {content.start.title}
          </h2>
          <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-3">
            {content.start.entries.map((entry) => (
              <li key={entry.path} className="min-w-0">
                <Link
                  to={withLang(entry.path, locale)}
                  className={cn(
                    guideChoiceItemSurfaceClassName,
                    guideFocusRingRoundedClassName,
                    'text-foreground flex h-full flex-col gap-1 no-underline',
                  )}
                >
                  <span className="flex items-center justify-between gap-3 text-base font-semibold">
                    {entry.title}
                    <ArrowRightIcon
                      aria-hidden="true"
                      size={16}
                      className="text-link shrink-0"
                    />
                  </span>
                  <span className={guideChoiceBodyClassName}>{entry.body}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
        <div className="border-border mt-12 grid gap-x-12 gap-y-10 border-t pt-10 md:grid-cols-2">
          {content.groups.map((group) => (
            <section key={group.id} aria-labelledby={`guides-${group.id}`}>
              <h2
                id={`guides-${group.id}`}
                className={cn(groupHeadingClassName, 'mb-1')}
              >
                {group.title}
              </h2>
              <ul className="m-0 list-none p-0">
                {group.entries.map((entry) => (
                  <li key={entry.path}>
                    <Link
                      to={withLang(entry.path, locale)}
                      className={cn(
                        'text-link hover:text-link-hover inline-flex min-h-10 items-center text-base no-underline hover:underline hover:underline-offset-3',
                        guideFocusRingRoundedClassName,
                      )}
                    >
                      {entry.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </GuideShell>
      <PublicFooter />
    </>
  )
}
