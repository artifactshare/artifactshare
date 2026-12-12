import type { Ref } from 'react'
import { CopyableCodeBlock } from '~/components/app/copyable-code-block'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import { useT } from '~/hooks/use-t'
import { TeamMutedParagraph } from '~/components/form/team-muted'
import { settingsSubheadingClassName } from '~/components/form/settings-text-styles'
import { cn } from '~/lib/utils'

export function CreatedTokenPanel({
  name,
  token,
  headingRef,
}: {
  name: string
  token: string
  headingRef?: Ref<HTMLHeadingElement>
}) {
  const { t } = useT()

  return (
    <div className="flex flex-col gap-2">
      <h3
        ref={headingRef}
        tabIndex={-1}
        aria-describedby="created-token-warning"
        className={cn(settingsSubheadingClassName, focusReturnTargetClassName)}
      >
        {t('team.tokens.createdTitle', { name })}
      </h3>
      <TeamMutedParagraph id="created-token-warning">
        {t('team.tokens.createdWarning')}
      </TeamMutedParagraph>
      <CopyableCodeBlock
        code={token}
        name={t('team.tokens.api.title')}
        labels={{
          copy: t('team.tokens.copy'),
          copied: t('team.tokens.copied'),
          failed: t('team.tokens.copyFailed'),
        }}
        copyButtonVariant="default"
        wrap
        secret
      />
    </div>
  )
}
