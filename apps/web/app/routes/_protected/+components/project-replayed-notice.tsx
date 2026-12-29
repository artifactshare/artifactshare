import { InfoIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import { Alert, AlertTitle } from '@artifactshare/ui/alert'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { useT } from '~/hooks/use-t'

export function useReplayedNotice(projectId: string, replayed: boolean) {
  const [shownFor, setShownFor] = useState(replayed ? projectId : null)
  useAdjustOnChange(projectId, () => setShownFor(replayed ? projectId : null))
  return shownFor === projectId
}

function focusOnMount(node: HTMLElement | null) {
  node?.focus()
}

export function ProjectReplayedNotice({ name }: { name: string }) {
  const { t } = useT()
  return (
    <Alert
      ref={focusOnMount}
      role="status"
      tabIndex={-1}
      className={focusReturnTargetClassName}
    >
      <InfoIcon aria-hidden="true" />
      <AlertTitle className="text-pretty wrap-break-word">
        {t('project.createReplayed', { name })}
      </AlertTitle>
    </Alert>
  )
}
