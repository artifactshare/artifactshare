import { NavLink } from 'react-router'
import { useT } from '~/hooks/use-t'
import { primaryNavItems } from './primary-nav'

export function BottomTabBar() {
  const { t } = useT()
  return (
    <nav
      data-bottom-tab-bar
      aria-label={t('tb.homeView')}
      className="bg-background border-divider max-nav:flex fixed inset-x-0 bottom-0 z-(--z-topbar) hidden h-[var(--spacing-bottom-tab-bar)] items-stretch justify-around border-t pb-[var(--spacing-1)]"
    >
      {primaryNavItems.map(([to, key, Icon]) => (
        <NavLink
          key={to}
          to={to}
          end={to === '/'}
          className="text-muted-foreground aria-[current=page]:text-foreground aria-[current=page]:bg-accent focus-visible:ring-ring/50 m-1 flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[var(--r-md)] text-xs whitespace-nowrap outline-none focus-visible:ring-3 aria-[current=page]:font-medium"
          aria-label={t(key)}
        >
          {({ isActive }) => (
            <>
              <Icon
                size={18}
                weight={isActive ? 'fill' : undefined}
                aria-hidden="true"
              />
              <span>{t(key)}</span>
            </>
          )}
        </NavLink>
      ))}
    </nav>
  )
}
