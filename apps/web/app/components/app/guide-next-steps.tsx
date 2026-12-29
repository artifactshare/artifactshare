import { Link } from 'react-router'
import { Inline } from '~/components/layout/inline'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import { withLang } from '~/lib/connect-link'
import { guideCopy, guidePath, type GuideSlug } from '~/lib/guides'
import {
  guideSectionFollowClassName,
  guideStepLinkClassName,
} from './guide-styles'

export function GuideNextSteps({ next }: { next: GuideSlug }) {
  const { locale, t } = useT()
  return (
    <Inline
      gap="4"
      align="center"
      justify="between"
      wrap
      className={guideSectionFollowClassName}
    >
      <p className="text-muted-foreground m-0 text-base">
        {t('guide.readNext')}:{' '}
        <Link to={guidePath(next, locale)} className={guideStepLinkClassName}>
          {guideCopy(next, locale).title}
        </Link>
      </p>
      <Button asChild variant="outline">
        <Link to={withLang('/start', locale)}>{t('guide.start')}</Link>
      </Button>
    </Inline>
  )
}
