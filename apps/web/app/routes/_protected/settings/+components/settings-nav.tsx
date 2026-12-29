import {
  PulseIcon,
  CardsIcon,
  ChartBarIcon,
  CreditCardIcon,
  PlugIcon,
  TerminalWindowIcon,
  RobotIcon,
  ExportIcon,
  GearIcon,
  PuzzlePieceIcon,
  UsersIcon,
  CaretDownIcon,
} from '@phosphor-icons/react'
import { useState, type ReactNode } from 'react'
import {
  Link,
  matchPath,
  resolvePath,
  useLocation,
  useResolvedPath,
} from 'react-router'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import {
  settingsAdminPageAccess,
  type SettingsAdminPage,
} from '~/lib/settings-access'
import { Button } from '@artifactshare/ui/button'
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetClose,
} from '@artifactshare/ui/sheet'

const GROUPS: {
  label: TKey
  items: {
    to: string
    label: TKey
    icon: typeof UsersIcon
    adminPage?: SettingsAdminPage
    skills?: true
  }[]
}[] = [
  {
    label: 'settings.group.your',
    items: [
      {
        to: 'tokens',
        label: 'settings.connections',
        icon: TerminalWindowIcon,
      },
      {
        to: 'skills',
        label: 'settings.mySkill',
        icon: PuzzlePieceIcon,
        skills: true,
      },
      {
        to: 'analytics',
        label: 'settings.analytics',
        icon: ChartBarIcon,
      },
    ],
  },
  {
    label: 'settings.group.workspace',
    items: [
      { to: 'general', label: 'team.general', icon: GearIcon },
      { to: '.', label: 'team.members', icon: UsersIcon },
      {
        to: 'workspace-skills',
        label: 'settings.workspaceSkills',
        icon: PuzzlePieceIcon,
        skills: true,
      },
      {
        to: 'bots',
        label: 'team.bots',
        icon: RobotIcon,
        adminPage: 'bots',
      },
      {
        to: 'external-access',
        label: 'team.externalAccess',
        icon: ExportIcon,
      },
      {
        to: 'integrations',
        label: 'team.integrations',
        icon: PlugIcon,
      },
    ],
  },
  {
    label: 'settings.group.admin',
    items: [
      {
        to: 'activity',
        label: 'team.activity',
        icon: PulseIcon,
        adminPage: 'activity',
      },
      {
        to: 'inventory',
        label: 'team.inventory',
        icon: CardsIcon,
        adminPage: 'inventory',
      },
      { to: 'billing', label: 'team.billing', icon: CreditCardIcon },
    ],
  },
]

type SettingsNavProps = {
  children: ReactNode
  currentUserIsAdmin: boolean
  workspaceKind: 'upgrade' | 'team'
  skillsEnabled?: boolean
}
export function SettingsNav(props: SettingsNavProps) {
  const { pathname } = useLocation()
  return <SettingsNavigation {...props} pathname={pathname} />
}
type NavPlaceProps = Pick<
  SettingsNavProps,
  'currentUserIsAdmin' | 'workspaceKind' | 'skillsEnabled'
>

export function settingsNavGroups({
  currentUserIsAdmin,
  workspaceKind,
  skillsEnabled = false,
}: NavPlaceProps) {
  const groups = GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(
      ({ adminPage, skills }) =>
        (!skills || skillsEnabled) &&
        (!adminPage ||
          settingsAdminPageAccess(adminPage, {
            isAdmin: currentUserIsAdmin,
            team: workspaceKind === 'team',
          }) === 'allowed'),
    ),
  })).filter((group) => group.items.length)
  return groups.reduce<typeof groups>((kept, group) => {
    const previous = kept.at(-1)
    if (group.items.length === 1 && previous)
      return [
        ...kept.slice(0, -1),
        { ...previous, items: [...previous.items, ...group.items] },
      ]
    return [...kept, group]
  }, [])
}

export function useSettingsNavPlace({
  pathname,
  currentUserIsAdmin,
  workspaceKind,
  skillsEnabled,
}: NavPlaceProps & {
  pathname: string
}) {
  const shellPath = useResolvedPath('.').pathname
  const groups = settingsNavGroups({
    currentUserIsAdmin,
    workspaceKind,
    skillsEnabled,
  }).map((group) => ({
    ...group,
    items: group.items.map((item) => ({
      ...item,
      to: resolvePath(item.to, shellPath).pathname,
    })),
  }))
  const matchesItem = (item: { to: string }) =>
    matchPath({ path: item.to, end: item.to === shellPath }, pathname)
  const currentGroup = groups.find((group) => group.items.some(matchesItem))
  const current = currentGroup?.items.find(matchesItem)
  return { groups, currentGroup, current, shellPath }
}

export function SettingsNavigation({
  pathname,
  children,
  currentUserIsAdmin,
  workspaceKind,
  skillsEnabled,
}: SettingsNavProps & { pathname: string }) {
  const { t } = useT()
  const [openPath, setOpenPath] = useState<string | null>(null)
  const { groups, currentGroup, current } = useSettingsNavPlace({
    pathname,
    currentUserIsAdmin,
    workspaceKind,
    skillsEnabled,
  })
  const menu = (
    <nav aria-label={t('team.nav.label')} className="flex flex-col gap-4">
      {groups.map((group) => (
        <section key={group.label} className="flex flex-col gap-1">
          <h2 className="text-muted-foreground px-3 text-xs font-medium">
            {t(group.label)}
          </h2>
          {group.items.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              aria-current={current?.to === to ? 'page' : undefined}
              onClick={() => setOpenPath(null)}
              className="text-muted-foreground hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground focus-visible:outline-ring stack:min-h-8 flex min-h-11 items-center gap-2 rounded-md px-3 text-sm no-underline focus-visible:outline-2"
            >
              <Icon
                size={16}
                weight={current?.to === to ? 'fill' : undefined}
                aria-hidden="true"
              />
              <span>{t(label)}</span>
            </Link>
          ))}
        </section>
      ))}
    </nav>
  )
  return (
    <div className="max-stack:grid-cols-[1fr] max-stack:gap-4 grid grid-cols-[200px_minmax(0,1fr)] items-start gap-6">
      <div className="max-stack:hidden left-nav:top-6 sticky top-16">
        {menu}
      </div>
      <div className="stack:hidden">
        <Sheet
          open={openPath === pathname}
          onOpenChange={(open) => setOpenPath(open ? pathname : null)}
        >
          <SheetTrigger asChild>
            <Button
              variant="outline"
              className="min-h-11 w-full justify-between"
            >
              <span className="flex flex-col items-start">
                <span>{t(current?.label ?? 'team.settings')}</span>
                {currentGroup ? (
                  <span className="text-muted-foreground text-xs">
                    {t(currentGroup.label)}
                  </span>
                ) : null}
              </span>
              <CaretDownIcon aria-hidden="true" size={16} />
            </Button>
          </SheetTrigger>
          <SheetContent
            side="bottom"
            aria-describedby={undefined}
            className="max-h-(--height-search-filter-sheet) rounded-t-xl"
          >
            <SheetHeader>
              <SheetTitle>{t('team.settings')}</SheetTitle>
              <SheetClose asChild>
                <Button variant="ghost" size="sm">
                  {t('settings.close')}
                </Button>
              </SheetClose>
            </SheetHeader>
            <div className="overflow-y-auto px-3 pb-6">{menu}</div>
          </SheetContent>
        </Sheet>
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}
