import { useT } from '~/hooks/use-t'
import { cn } from '@artifactshare/ui/utils'

export function CharacterCounter({
  id,
  length,
  max,
  className,
}: {
  id: string
  length: number
  max: number
  className?: string
}) {
  const { t } = useT()
  return (
    <p
      id={id}
      className={cn(
        'text-muted-foreground text-xs tabular-nums',
        length > max && 'text-destructive',
        className,
      )}
    >
      {t('form.characterCount', { n: length, max })}
    </p>
  )
}
