import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { Link } from 'react-router'
import { PublicFooter } from '~/components/app/public-footer'
import { PUBLIC_MAIN_ID, PublicHeader } from '~/components/app/public-header'
import { guideStepLinkClassName } from '~/components/app/guide-styles'
import { Stack } from '~/components/layout/stack'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import { BLOG_POSTS, blogPostPath } from '~/lib/blog'
import { withLang } from '~/lib/connect-link'
import { SKILL_STARTERS } from '~/lib/skill-starters'
import { showcaseUrl } from '~/routes/_protected/+lib/skill-starters'

const SIGN_IN_HREF = `/sign-in?next=${encodeURIComponent('/skills')}`

const STEPS = [
  ['skillsStart.step1.title', 'skillsStart.step1.body'],
  ['skillsStart.step2.title', 'skillsStart.step2.body'],
  ['skillsStart.step3.title', 'skillsStart.step3.body'],
] as const

const sectionTitleClassName = 'text-foreground m-0 text-xl font-semibold'
const leadClassName =
  'text-muted-foreground m-0 max-w-prose text-base text-pretty'

export function SkillsStartPage() {
  const { t, locale } = useT()
  const starters =
    locale === 'ja' ? SKILL_STARTERS.toReversed() : SKILL_STARTERS
  return (
    <>
      <PublicHeader />
      <main
        id={PUBLIC_MAIN_ID}
        className="text-foreground mx-auto w-full max-w-5xl px-6 pt-12 pb-20 max-sm:px-4 max-sm:pt-8"
      >
        <Stack gap="12">
          <Stack gap="4">
            <h1 className="m-0 text-2xl leading-tight font-semibold tracking-tight text-balance sm:text-4xl">
              {t('skillsStart.title')}
            </h1>
            <p className={leadClassName}>{t('skillsStart.lede')}</p>
            <Stack gap="2" align="start">
              <Button asChild size="lg" className="max-tablet:min-h-11">
                <Link to={SIGN_IN_HREF}>{t('skillsStart.cta')}</Link>
              </Button>
              <p className="text-muted-foreground m-0 text-sm">
                {t('skillsStart.ctaNote')}
              </p>
              <p className="text-muted-foreground m-0 max-w-prose text-sm text-pretty">
                {t('skillsStart.credit')}
              </p>
            </Stack>
          </Stack>

          <Stack gap="4" asChild>
            <section aria-labelledby="skills-start-samples">
              <Stack gap="2">
                <h2 id="skills-start-samples" className={sectionTitleClassName}>
                  {t('skillsStart.samples.title')}
                </h2>
                <p className={leadClassName}>{t('skillsStart.samples.lead')}</p>
              </Stack>
              <ul className="m-0 grid list-none grid-cols-1 gap-6 p-0 md:grid-cols-3">
                {starters.map((starter) => (
                  <li key={starter.id}>
                    <a
                      href={showcaseUrl(starter.id, locale)}
                      target="_blank"
                      rel="noopener"
                      className="group focus-visible:outline-ring block rounded-[var(--r-lg)] no-underline focus-visible:outline-2 focus-visible:outline-offset-4"
                    >
                      <img
                        src={starter.preview[locale]}
                        alt=""
                        width={720}
                        height={450}
                        className="border-border bg-muted group-hover:border-border-strong block h-auto w-full rounded-[var(--r-lg)] border"
                      />
                      <span className="text-foreground mt-3 flex items-center gap-1.5 text-base font-semibold underline-offset-2 group-hover:underline">
                        {t(starter.title)}
                        <ArrowSquareOutIcon
                          size={14}
                          aria-hidden="true"
                          className="text-muted-foreground shrink-0"
                        />
                        <span className="sr-only">
                          {t('vw.skillOfficialSampleNewTab')}
                        </span>
                      </span>
                      <span className="text-muted-foreground mt-1 block text-sm text-pretty">
                        {t(starter.description)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
              <p className="m-0 max-w-prose text-base text-pretty">
                {t('skillsStart.samples.own')}
              </p>
            </section>
          </Stack>

          <Stack gap="4" asChild>
            <section aria-labelledby="skills-start-steps">
              <h2 id="skills-start-steps" className={sectionTitleClassName}>
                {t('skillsStart.steps.title')}
              </h2>
              <ol className="m-0 grid list-none grid-cols-1 gap-6 p-0 md:grid-cols-3">
                {STEPS.map(([title, body], index) => (
                  <li key={title} className="border-divider border-t pt-4">
                    <h3 className="text-foreground m-0 text-base font-semibold">
                      {index + 1}. {t(title)}
                    </h3>
                    <p className="text-muted-foreground m-0 mt-1 text-sm text-pretty">
                      {t(body)}
                    </p>
                    {title === 'skillsStart.step2.title' ? (
                      <Link
                        to={withLang('/connect', locale)}
                        className="text-link mt-2 inline-block text-sm underline underline-offset-2"
                      >
                        {t('home.ai.allSteps')}
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ol>
              {locale === 'ja' ? (
                <p className="text-muted-foreground m-0 text-base">
                  {t('guide.readNext')}:{' '}
                  <Link
                    to={blogPostPath(BLOG_POSTS[0])}
                    className={guideStepLinkClassName}
                  >
                    {BLOG_POSTS[0].title}
                  </Link>
                </p>
              ) : null}
            </section>
          </Stack>
        </Stack>
      </main>
      <PublicFooter />
    </>
  )
}
