import { MicrophoneIcon } from '@phosphor-icons/react'
import { useT } from '~/hooks/use-t'
import { Alert, AlertDescription, AlertTitle } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'

export function MediaPermissionNotice({
  onEnable,
  onDismiss,
}: {
  onEnable: () => void
  onDismiss: () => void
}) {
  const { t } = useT()
  return (
    <Alert role="status" className="px-3.5 py-3 shadow-[var(--shadow-lg)]">
      <MicrophoneIcon aria-hidden="true" />
      <AlertTitle>{t('vw.media.title')}</AlertTitle>
      <AlertDescription className="text-pretty">
        <p>{t('vw.media.body')}</p>
        <div className="mt-2.5 flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            {t('vw.media.dismiss')}
          </Button>
          <Button size="sm" onClick={onEnable}>
            {t('vw.media.enable')}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  )
}
