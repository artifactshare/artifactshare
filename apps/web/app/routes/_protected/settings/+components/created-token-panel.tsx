import type { Ref } from 'react'
import { CopyableCodeBlock } from '~/components/app/copyable-code-block'
import { Button } from '@artifactshare/ui/button'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import { useT } from '~/hooks/use-t'
import { TeamMutedParagraph } from '~/components/form/team-muted'
import { settingsSubheadingClassName } from '~/components/form/settings-text-styles'
import { cn } from '@artifactshare/ui/utils'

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

export function ExistingTokenPanel({
  name,
  revokeId,
  headingRef,
  onRevoke,
}: {
  name: string
  revokeId: string
  headingRef?: Ref<HTMLHeadingElement>
  onRevoke: () => void
}) {
  const { t } = useT()

  return (
    <div className="flex flex-col items-start gap-2">
      <h3
        ref={headingRef}
        tabIndex={-1}
        aria-describedby="existing-token-note"
        className={cn(settingsSubheadingClassName, focusReturnTargetClassName)}
      >
        {t('team.tokens.existingTitle', { name })}
      </h3>
      <TeamMutedParagraph id="existing-token-note">
        {t('team.tokens.existingBody')}
      </TeamMutedParagraph>
      <Button
        variant="outline"
        size="sm"
        type="button"
        id={revokeId}
        onClick={onRevoke}
        aria-label={t('team.tokens.existingRevoke')}
        className="max-sm:min-h-11"
      >
        {t('team.tokens.revoke')}
      </Button>
    </div>
  )
}
