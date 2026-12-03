import {
  FileHtmlIcon,
  FileIcon,
  FileMdIcon,
  FilePdfIcon,
  FileVideoIcon,
  GlobeIcon,
  type Icon as PhosphorIcon,
} from '@phosphor-icons/react'
import type { ArtifactType } from '~/lib/artifact-type'
import { cn } from '~/lib/utils'

const ICON: Record<ArtifactType, PhosphorIcon> = {
  html: FileHtmlIcon,
  md: FileMdIcon,
  pdf: FilePdfIcon,
  video: FileVideoIcon,
  static_site: GlobeIcon,
}

interface FileTypeIconProps {
  renderType: ArtifactType | null
  size?: 'md' | 'sm'
}

export function FileTypeIcon({ renderType, size = 'md' }: FileTypeIconProps) {
  const Icon = renderType ? ICON[renderType] : FileIcon
  const isSm = size === 'sm'
  return (
    <span
      className={cn(
        'border-divider bg-muted text-muted-foreground inline-flex shrink-0 items-center justify-center border select-none',
        isSm ? 'size-5 rounded-[var(--r-sm)]' : 'size-6 rounded-[4px]',
      )}
      aria-hidden="true"
    >
      <Icon size={isSm ? 14 : 16} />
    </span>
  )
}
