import { Badge } from '@artifactshare/ui/badge'
import { useT } from '~/hooks/use-t'

export function OfficialSkillBadge({ className }: { className?: string }) {
  const { t } = useT()
  return (
    <Badge variant="outline" className={className}>
      {t('skills.officialBadge')}
    </Badge>
  )
}
