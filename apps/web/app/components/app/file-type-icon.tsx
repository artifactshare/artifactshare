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
import { cn } from '@artifactshare/ui/utils'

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

const TILE = {
  sm: { className: 'size-5', icon: 14 },
  md: { className: 'size-6', icon: 16 },
  lg: { className: 'size-14 rounded-[var(--r-lg)]', icon: 28 },
} as const

interface FileTypeIconProps {
  kind: ArtifactKind | null
  size?: 'lg' | 'md' | 'sm'
}

export function FileTypeIcon({ kind, size = 'md' }: FileTypeIconProps) {
  const Icon = kind ? ICON[kind] : FileIcon
  return (
    <span
      className={cn(
        'border-divider bg-muted text-muted-foreground inline-flex shrink-0 items-center justify-center rounded-[var(--r-sm)] border select-none',
        TILE[size].className,
      )}
      aria-hidden="true"
    >
      <Icon size={TILE[size].icon} />
    </span>
  )
}
