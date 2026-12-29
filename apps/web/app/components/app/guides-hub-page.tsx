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
import { guidesHubContent, type GuidesHubEntry } from '~/lib/guides-hub-content'
import { cn } from '@artifactshare/ui/utils'

function GuideEntryLink({
  entry,
  locale,
  featured = false,
}: {
  entry: GuidesHubEntry
  locale: Locale
  featured?: boolean
}) {
  return (
    <Link
      to={withLang(entry.path, locale)}
      className={cn(
        guideChoiceItemSurfaceClassName,
        guideFocusRingRoundedClassName,
        'text-foreground flex h-full flex-col no-underline',
        featured ? 'gap-2' : 'gap-1',
      )}
    >
      <span
        className={
          featured ? 'text-xl font-semibold' : guideChoiceTitleClassName
        }
      >
        {entry.title}
      </span>
      <span
        className={
          featured
            ? 'text-muted-foreground text-base leading-[var(--lh-prose)]'
            : guideChoiceBodyClassName
        }
      >
        {entry.body}
      </span>
    </Link>
  )
}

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
        <GuideEntryLink entry={content.intro} locale={locale} featured />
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
                  <GuideEntryLink entry={entry} locale={locale} />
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
