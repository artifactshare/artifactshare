import { IconButton } from '@artifactshare/ui/icon-button'
import { useT } from '~/hooks/use-t'
import { copyShareUrl } from '~/lib/clipboard'
import { buildShareableUrl } from '~/lib/share-url'
import { CopyIcon } from '@phosphor-icons/react'
import type { Visibility } from '~/lib/shareable-types'

export interface CopyUrlButtonProps {
  shareableId: string
  visibility: Visibility
  className?: string
  onOpenSharing?: () => void
  sharingActionSignal?: AbortSignal
}

export function CopyUrlButton({
  shareableId,
  visibility,
  className,
  onOpenSharing,
  sharingActionSignal,
}: CopyUrlButtonProps) {
  const translator = useT()
  const { t } = translator
  return (
    <IconButton
      type="button"
      icon={CopyIcon}
      size="sm"
      className={className}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void copyShareableUrl(shareableId, visibility, translator, {
          onOpenSharing,
          sharingActionSignal,
        })
      }}
      aria-label={t('vw.copyUrl')}
      title={t('vw.copyUrl')}
    />
  )
}

export function copyShareableUrl(
  shareableId: string,
  visibility: Visibility,
  translator: ReturnType<typeof useT>,
  options: {
    onOpenSharing?: () => void
    sharingActionSignal?: AbortSignal
  } = {},
) {
  return copyShareUrl(
    buildShareableUrl(shareableId, visibility),
    translator,
    options,
  )
}
