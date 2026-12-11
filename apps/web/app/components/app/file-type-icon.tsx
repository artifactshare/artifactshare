import {
  FileHtmlIcon,
  FileIcon,
  FileMdIcon,
  FilePdfIcon,
  FileVideoIcon,
  GlobeIcon,
  PuzzlePieceIcon,
  type Icon as PhosphorIcon,
} from '@phosphor-icons/react'
import type { ArtifactKind } from '~/lib/shareable-types'
import { cn } from '~/lib/utils'

const ICON: Record<ArtifactKind, PhosphorIcon> = {
  html_page: FileHtmlIcon,
  markdown_page: FileMdIcon,
  pdf: FilePdfIcon,
  video: FileVideoIcon,
  static_site: GlobeIcon,
  skill: PuzzlePieceIcon,
  spa: FileIcon,
  workspace_app: FileIcon,
}

interface FileTypeIconProps {
  kind: ArtifactKind | null
  size?: 'md' | 'sm'
}

export function FileTypeIcon({ kind, size = 'md' }: FileTypeIconProps) {
  const Icon = kind ? ICON[kind] : FileIcon
  const isSm = size === 'sm'
  return (
    <span
      className={cn(
        'border-divider bg-muted text-muted-foreground inline-flex shrink-0 items-center justify-center rounded-[var(--r-sm)] border select-none',
        isSm ? 'size-5' : 'size-6',
      )}
      aria-hidden="true"
    >
      <Icon size={isSm ? 14 : 16} />
    </span>
  )
}
