import {
  FilesIcon,
  ClockCounterClockwiseIcon,
  GearIcon,
  HouseIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  PuzzlePieceIcon,
  StackIcon,
  type Icon,
} from '@phosphor-icons/react'
import type { TKey } from '~/i18n/messages'

export type JoinedProjectNav = {
  id: string
  name: string
  newCount: number
  workspaceName?: string
}

export type NavItem = {
  to: string
  label: TKey
  icon: Icon
  section?: string
}

const home: NavItem = { to: '/', label: 'tb.home', icon: HouseIcon }
const recent: NavItem = {
  to: '/recent',
  label: 'tb.recent',
  icon: ClockCounterClockwiseIcon,
}
const files: NavItem = {
  to: '/files',
  label: 'home.myFiles',
  icon: FilesIcon,
}
const skillsPage: NavItem = {
  to: '/skills',
  label: 'tb.skills',
  icon: PuzzlePieceIcon,
}

const meetingsPage: NavItem = {
  to: '/meetings',
  label: 'meetings.title',
  icon: MicrophoneIcon,
}

export const projectsNavItem: NavItem = {
  to: '/projects',
  label: 'tb.projects',
  icon: StackIcon,
}

export const searchNavItem: NavItem = {
  to: '/search',
  label: 'pal.search',
  icon: MagnifyingGlassIcon,
}

export const settingsNavItem: NavItem = {
  to: '/settings/tokens',
  label: 'team.settings',
  icon: GearIcon,
  section: '/settings',
}

export type OptionalPages = { skills?: boolean; meetings?: boolean }

export function primaryNav({ skills, meetings }: OptionalPages) {
  return [
    home,
    recent,
    files,
    ...(meetings ? [meetingsPage] : []),
    ...(skills ? [skillsPage] : []),
  ]
}

export const tabBarNav = [home, files, projectsNavItem]

export function isNavItemCurrent(
  { to, section = to }: Pick<NavItem, 'to' | 'section'>,
  pathname: string,
) {
  return (
    pathname === section ||
    (section !== '/' && pathname.startsWith(`${section}/`))
  )
}

export const PROJECTS_IN_MENU = 8
