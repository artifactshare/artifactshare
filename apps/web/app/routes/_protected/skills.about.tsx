import type { Route } from './+types/skills.about'
import {
  AppPageHeader,
  AppPageHeaderMain,
  AppPageHeaderTitle,
} from '~/components/app/app-page-header'
import { listMainClassName } from '~/components/app/page-shell-styles'
import { useT } from '~/hooks/use-t'
import { pageTitleMeta } from '~/lib/page-title'
import { SkillExplainer, SkillsBreadcrumb } from './+components/skill-catalog'
import { loadSkillsAboutPage } from './+lib/skills.server'

export function loader({ context }: Route.LoaderArgs) {
  return loadSkillsAboutPage(context)
}

export const meta = pageTitleMeta('skills.about.title')

export default function SkillsAboutPage() {
  const { t } = useT()
  return (
    <main className={listMainClassName}>
      <SkillsBreadcrumb current={t('skills.about.title')} />
      <AppPageHeader>
        <AppPageHeaderMain>
          <AppPageHeaderTitle>{t('skills.about.title')}</AppPageHeaderTitle>
          <p className="text-muted-foreground mt-1 max-w-(--spacing-guide-shell-prose-max) text-sm text-pretty">
            {t('skills.about.lead')}
          </p>
        </AppPageHeaderMain>
      </AppPageHeader>
      <SkillExplainer />
    </main>
  )
}
