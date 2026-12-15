import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { Link } from 'react-router'
import type { Route } from './+types/skills.official.$starterId'
import {
  AppPageHeader,
  AppPageHeaderMain,
  AppPageHeaderTitle,
} from '~/components/app/app-page-header'
import { AppSectionHeader } from '~/components/app/app-section-header'
import { PageBreadcrumb } from '~/components/app/page-breadcrumb'
import { listMainClassName } from '~/components/app/page-shell-styles'
import {
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '~/components/ui/breadcrumb'
import { useT } from '~/hooks/use-t'
import { catalogPageTitle } from '~/lib/page-title'
import { saveDefaultSkill } from '~/lib/skill-default'
import { skillStarter } from '~/lib/skill-starters'
import { cn } from '~/lib/utils'
import { DefaultControl, DefaultRow } from './+components/skill-settings'
import { AskRow, skillLinkClassName } from './+components/skill-catalog'
import { SKILL_SHOWCASE_URLS } from './+lib/skill-starters'
import { loadOfficialSkillPage } from './+lib/skills.server'

export function loader({ context, params }: Route.LoaderArgs) {
  return loadOfficialSkillPage(context, params.starterId)
}

export function meta({ loaderData, matches }: Route.MetaArgs) {
  return loaderData
    ? catalogPageTitle(matches, skillStarter(loaderData.starter).title)
    : []
}

export default function OfficialSkillPage({
  loaderData,
}: Route.ComponentProps) {
  const { t } = useT()
  const starter = skillStarter(loaderData.starter)
  const title = t(starter.title)
  const sample = SKILL_SHOWCASE_URLS[starter.id]

  return (
    <main className={listMainClassName}>
      <PageBreadcrumb aria-label={t('project.location')}>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to="/skills">{t('skills.title')}</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{title}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </PageBreadcrumb>

      <AppPageHeader>
        <AppPageHeaderMain>
          <AppPageHeaderTitle>{title}</AppPageHeaderTitle>
          <p className="text-muted-foreground mt-1 max-w-(--spacing-guide-shell-prose-max) text-sm text-pretty">
            {t(starter.description)}
          </p>
          <p className="text-muted-foreground mt-2 text-xs">
            {t('skills.officialPage.meta')}
          </p>
        </AppPageHeaderMain>
      </AppPageHeader>

      <div className="stack:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] grid grid-cols-1 items-start gap-10">
        <section
          aria-labelledby="skill-asks-title"
          className="stack:col-start-1 stack:row-start-1 flex flex-col gap-3"
        >
          <AppSectionHeader
            titleId="skill-asks-title"
            title={t('skills.detail.asks.title')}
            className="mb-0"
          />
          <ul className="border-border m-0 list-none rounded-[var(--r-lg)] border p-0">
            <AskRow
              prompt={t('skills.detail.ask.named.prompt', { title })}
              when={t('skills.officialPage.askWhen')}
            />
          </ul>
        </section>
        <aside
          aria-label={t('skills.detail.settings')}
          className="stack:col-start-2 stack:row-span-2 stack:row-start-1 flex flex-col gap-3"
        >
          <h2
            id="skill-defaults-title"
            className="text-foreground m-0 text-sm font-semibold"
          >
            {t('skills.detail.defaults.title')}
          </h2>
          <dl className="m-0 flex flex-col gap-4">
            <DefaultRow label={t('skill.panel.mine')}>
              <DefaultControl
                isDefault={false}
                canChange={loaderData.canAdd}
                save={() =>
                  saveDefaultSkill({ projectId: null, skillId: starter.id })
                }
                labels={{
                  status: 'skill.panel.myDefault',
                  notDefault: 'skill.panel.notMyDefault',
                  set: 'skill.panel.useAsMine',
                  clear: 'skill.panel.clearMine',
                  setDone: 'skill.panel.mineSet',
                  clearDone: 'skill.panel.mineCleared',
                }}
              />
              {loaderData.canAdd ? null : (
                <p className="text-muted-foreground m-0 text-xs leading-5 text-pretty">
                  {t('settings.mySkill.error.officialNotAllowed')}
                </p>
              )}
            </DefaultRow>
          </dl>
        </aside>
        <section
          aria-labelledby="skill-sample-title"
          className="stack:col-start-1 stack:row-start-2 flex flex-col gap-3"
        >
          <AppSectionHeader
            titleId="skill-sample-title"
            title={t('skills.officialPage.sample')}
            className="mb-0"
          />
          <a
            href={sample}
            target="_blank"
            rel="noopener"
            tabIndex={-1}
            aria-hidden="true"
            className="border-border bg-muted block overflow-hidden rounded-[var(--r-lg)] border"
          >
            <img
              src={starter.preview}
              alt=""
              width={720}
              height={450}
              className="block h-auto w-full"
            />
          </a>
          <a
            href={sample}
            target="_blank"
            rel="noopener"
            className={cn(
              skillLinkClassName,
              'inline-flex items-center gap-1 self-start text-sm',
            )}
          >
            {t('vw.skillOfficialSample')}
            <span className="sr-only">{t('vw.skillOfficialSampleNewTab')}</span>
            <ArrowSquareOutIcon size={14} aria-hidden="true" />
          </a>
        </section>
      </div>
    </main>
  )
}
