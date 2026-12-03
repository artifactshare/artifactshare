import {
  FilesIcon,
  ClockCounterClockwiseIcon,
  HouseIcon,
  StackIcon,
} from '@phosphor-icons/react'

export const primaryNavItems = [
  ['/', 'tb.home', HouseIcon],
  ['/recent', 'tb.recent', ClockCounterClockwiseIcon],
  ['/files', 'home.myFiles', FilesIcon],
  ['/projects', 'tb.projects', StackIcon],
] as const

export type JoinedProjectNav = {
  id: string
  name: string
  newCount: number
  workspaceName?: string
}
