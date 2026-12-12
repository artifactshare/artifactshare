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

export function primaryNav(skills: boolean | undefined) {
  return skills ? [...primaryNavItems, skillsNavItem] : primaryNavItems
}

export type JoinedProjectNav = {
  id: string
  name: string
  newCount: number
  workspaceName?: string
}
