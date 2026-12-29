import { NavLink } from 'react-router'
import { useT } from '~/hooks/use-t'
import { cn } from '@artifactshare/ui/utils'
import { primaryNav } from './primary-nav'

export function BottomTabBar({ skills = false }: { skills?: boolean }) {
  const { t } = useT()
  const items = primaryNav(skills)
  const crowded = items.length > 4
  return (
    <nav
      data-bottom-tab-bar
      aria-label={t('tb.homeView')}
      className="bg-background border-divider max-nav:flex fixed inset-x-0 bottom-0 z-(--z-topbar) hidden h-[var(--spacing-bottom-tab-bar)] items-stretch justify-around border-t pb-[var(--spacing-1)]"
    >
      {items.map(([to, key, Icon]) => (
        <NavLink
          key={to}
          to={to}
          end={to === '/'}
          className={cn(
            'text-muted-foreground aria-[current=page]:text-foreground aria-[current=page]:bg-accent focus-visible:ring-ring/50 m-1 flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[var(--r-md)] text-xs whitespace-nowrap outline-none focus-visible:ring-3 aria-[current=page]:font-medium',
            crowded && 'mx-0.5',
          )}
          aria-label={t(key)}
        >
          {({ isActive }) => (
            <>
              <Icon
                size={18}
                weight={isActive ? 'fill' : undefined}
                aria-hidden="true"
              />
              <span
                className={cn(
                  'max-w-full truncate',
                  crowded && 'text-[length:var(--text-size-2xs)]',
                )}
              >
                {t(key)}
              </span>
            </>
          )}
        </NavLink>
      ))}
    </nav>
  )
}
