import { PublicHeader } from '~/components/app/public-header'
import { Link } from 'react-router'
import { CopyableCodeBlock } from '~/components/app/copyable-code-block'
import { GuideMain, GuideShell } from '~/components/app/guide-shell'
import { PublicFooter } from '~/components/app/public-footer'
import {
  guideChoiceHeadingClassName,
  guideHeroClassName,
  guideLeadClassName,
  guideNotesSectionClassName,
  guideNotesTitleClassName,
  guideStepLinkClassName,
  guideSubClassName,
  guideSubInlineLinksClassName,
} from '~/components/app/guide-styles'
import { Badge } from '@artifactshare/ui/badge'
import { cn } from '@artifactshare/ui/utils'
import { type Locale } from '~/i18n/messages'
import { withLang } from '~/lib/connect-link'
import { APEX_HOST } from '~/lib/hosts'
import { shareWithAiContent } from '~/lib/share-with-ai-content'
import {
  SHARE_WITH_AI_EN_PATH,
  SHARE_WITH_AI_JA_PATH,
} from '~/lib/share-with-ai-link'
import { socialMeta } from '~/lib/social-meta'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import type { Route } from './+types/share-with-ai'
export { SHARE_WITH_AI_EN_PATH, SHARE_WITH_AI_JA_PATH }

const EN_CANONICAL = `https://${APEX_HOST}${SHARE_WITH_AI_EN_PATH}`
const JA_CANONICAL = `https://${APEX_HOST}${SHARE_WITH_AI_JA_PATH}`
const OG_IMAGE_URL = `https://${APEX_HOST}/og-image`

function canonicalForLocale(locale: Locale): string {
  return locale === 'ja' ? JA_CANONICAL : EN_CANONICAL
}

export function shareWithAiMeta(locale: Locale) {
  const og = shareWithAiContent(locale).og
  const canonical = canonicalForLocale(locale)
  return [
    { title: og.title },
    { name: 'description', content: og.description },
    { tagName: 'link', rel: 'canonical', href: canonical },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'en',
      href: EN_CANONICAL,
    },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'ja',
      href: JA_CANONICAL,
    },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'x-default',
      href: EN_CANONICAL,
    },
    ...socialMeta({
      title: og.title,
      description: og.description,
      url: canonical,
      image: OG_IMAGE_URL,
      imageAlt: og.title,
    }),
  ]
}

export function loader({ params }: Route.LoaderArgs) {
  return { locale: resolvePublicRouteLocale(params.locale) }
}

export function meta({ loaderData }: Route.MetaArgs) {
  return shareWithAiMeta(loaderData?.locale ?? 'en')
}

export function ShareWithAiPage({ locale }: { locale: Locale }) {
  const content = shareWithAiContent(locale)

  return (
    <>
      <PublicHeader />
      <GuideShell prose>
        <GuideMain>
          <header className={cn(guideHeroClassName, 'mb-10')}>
            <h1>{content.title}</h1>
            <p className={guideLeadClassName}>{content.intro}</p>
            <p className={guideSubInlineLinksClassName}>
              {content.connectLead.before}
              <Link to={withLang('/connect', locale)}>
                {content.connectLead.link}
              </Link>
              {content.connectLead.after}
            </p>
          </header>

          <section aria-labelledby="share-with-ai-tasks-heading">
            <h2
              id="share-with-ai-tasks-heading"
              className={cn(guideChoiceHeadingClassName, 'mb-2')}
            >
              {content.tasksHeading}
            </h2>
            <p className={guideSubClassName}>{content.tasksIntro}</p>
            {content.tasks.map((task) => (
              <article
                key={task.id}
                id={task.id}
                className="border-border scroll-mt-scroll-anchor border-b py-6 last:border-b-0"
              >
                <div className="flex items-center gap-3">
                  <h3 className="m-0 text-base font-semibold">{task.title}</h3>
                  {task.routes.includes('mcp') ? null : (
                    <Badge variant="muted">{content.cliOnly}</Badge>
                  )}
                </div>
                <p className={guideSubClassName}>{task.detail}</p>
                <CopyableCodeBlock
                  code={task.ask}
                  name={content.askLabel}
                  labels={content.copyLabels}
                  compact
                  className="mt-3 w-full min-w-0 [&_pre]:min-w-0 [&_pre_code]:[overflow-wrap:anywhere] [&_pre_code]:whitespace-pre-wrap"
                />
              </article>
            ))}
          </section>

          <section
            className={guideNotesSectionClassName}
            aria-labelledby="share-with-ai-next-heading"
          >
            <h2
              id="share-with-ai-next-heading"
              className={guideNotesTitleClassName}
            >
              {content.nextHeading}
            </h2>
            <ul className="m-0 list-none p-0">
              {content.nextLinks.map((link) => (
                <li key={link.path}>
                  <Link
                    to={withLang(link.path, locale)}
                    className={cn(
                      guideStepLinkClassName,
                      'inline-flex min-h-10 items-center',
                    )}
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </GuideMain>
      </GuideShell>
      <PublicFooter />
    </>
  )
}

export default function ShareWithAiRoute({ loaderData }: Route.ComponentProps) {
  return <ShareWithAiPage locale={loaderData.locale} />
}
