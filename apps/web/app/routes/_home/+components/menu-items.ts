import {
  FilesIcon,
  ClockCounterClockwiseIcon,
  GearIcon,
  HouseIcon,
  PuzzlePieceIcon,
  StackIcon,
  type Icon,
} from '@phosphor-icons/react'
import type { TKey } from '~/i18n/messages'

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

export const projectsNavItem: NavItem = {
  to: '/projects',
  label: 'tb.projects',
  icon: StackIcon,
}

export const settingsNavItem: NavItem = {
  to: '/settings/tokens',
  label: 'team.settings',
  icon: GearIcon,
  section: '/settings',
}

export function primaryNav(skills: boolean | undefined) {
  return skills ? [home, recent, files, skillsPage] : [home, recent, files]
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
