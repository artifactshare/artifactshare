import { Link } from 'react-router'
import type { Route } from './+types/skills.about'
import {
  AppPageHeader,
  AppPageHeaderMain,
  AppPageHeaderTitle,
} from '~/components/app/app-page-header'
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
import { pageTitleMeta } from '~/lib/page-title'
import { SkillExplainer } from './+components/skill-catalog'
import { loadSkillsAboutPage } from './+lib/skills.server'

export function loader({ context }: Route.LoaderArgs) {
  return loadSkillsAboutPage(context)
}

export const meta = pageTitleMeta('skills.about.title')

export default function SkillsAboutPage() {
  const { t } = useT()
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
            <BreadcrumbPage>{t('skills.about.title')}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </PageBreadcrumb>
      <AppPageHeader>
        <AppPageHeaderMain>
          <AppPageHeaderTitle>{t('skills.about.title')}</AppPageHeaderTitle>
          <p className="text-muted-foreground mt-1 max-w-(--spacing-guide-shell-prose-max) text-sm text-pretty">
            {t('skills.about.lead')}
          </p>
        </AppPageHeaderMain>
      </AppPageHeader>
      <SkillExplainer headingLevel={2} />
    </main>
  )
}
