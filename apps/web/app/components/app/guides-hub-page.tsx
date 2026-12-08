import { Link } from 'react-router'
import { PublicFooter } from '~/components/app/public-footer'
import { PublicHeader } from '~/components/app/public-header'
import { GuideShell } from '~/components/app/guide-shell'
import {
  guideChoiceBodyClassName,
  guideChoiceGridClassName,
  guideChoiceHeadingClassName,
  guideChoiceItemSurfaceClassName,
  guideChoiceSectionClassName,
  guideChoiceTitleClassName,
  guideFocusRingRoundedClassName,
  guideHeroClassName,
  guideLeadClassName,
} from '~/components/app/guide-styles'
import type { Locale } from '~/i18n/messages'
import { withLang } from '~/lib/connect-link'
import { guidesHubContent } from '~/lib/guides-hub-content'
import { cn } from '~/lib/utils'

export function GuidesHubPage({ locale }: { locale: Locale }) {
  const content = guidesHubContent(locale)
  return (
    <>
      <PublicHeader />
      <GuideShell prose className="max-w-guide-shell-max">
        <header className={guideHeroClassName}>
          <h1>{content.title}</h1>
          <p className={guideLeadClassName}>{content.lead}</p>
        </header>
        {content.groups.map((group) => (
          <section
            key={group.id}
            aria-labelledby={`guides-${group.id}`}
            className={guideChoiceSectionClassName}
          >
            <h2
              id={`guides-${group.id}`}
              className={guideChoiceHeadingClassName}
            >
              {group.title}
            </h2>
            <ul className={cn(guideChoiceGridClassName, 'm-0 list-none p-0')}>
              {group.entries.map((entry) => (
                <li key={entry.path} className="min-w-0">
                  <Link
                    to={withLang(entry.path, locale)}
                    className={cn(
                      guideChoiceItemSurfaceClassName,
                      guideFocusRingRoundedClassName,
                      'text-foreground flex h-full flex-col gap-1 no-underline',
                    )}
                  >
                    <span className={guideChoiceTitleClassName}>
                      {entry.title}
                    </span>
                    <span className={guideChoiceBodyClassName}>
                      {entry.body}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </GuideShell>
      <PublicFooter />
    </>
  )
}
