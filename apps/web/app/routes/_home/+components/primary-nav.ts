import {
  FilesIcon,
  ClockCounterClockwiseIcon,
  HouseIcon,
  PuzzlePieceIcon,
  StackIcon,
} from '@phosphor-icons/react'

export const primaryNavItems = [
  ['/', 'tb.home', HouseIcon],
  ['/recent', 'tb.recent', ClockCounterClockwiseIcon],
  ['/files', 'home.myFiles', FilesIcon],
  ['/projects', 'tb.projects', StackIcon],
] as const

const skillsNavItem = ['/skills', 'tb.skills', PuzzlePieceIcon] as const

export const topbarNavItemClassName =
  'max-wide:w-8 max-wide:justify-center max-wide:px-0'
export const topbarNavIconClassName = 'wide:max-topbar:hidden'
export const topbarNavLabelClassName = 'max-wide:hidden'

export function primaryNav(skills: boolean | undefined) {
  return skills ? [...primaryNavItems, skillsNavItem] : primaryNavItems
}

export type JoinedProjectNav = {
  id: string
  name: string
  newCount: number
  workspaceName?: string
}
