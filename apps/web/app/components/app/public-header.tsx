import { ListIcon } from '@phosphor-icons/react'
import { Link, useLocation } from 'react-router'
import { BrandMark } from '~/components/app/brand-mark'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { useT } from '~/hooks/use-t'
import { withLang } from '~/lib/connect-link'
import { cn } from '~/lib/utils'

export const PUBLIC_HEADER_ITEMS = [
  ['/about', 'lp.nav.product'],
  ['/pricing', 'lp.nav.pricing'],
  ['/share-with-ai', 'lp.nav.useWithAi'],
  ['/guides', 'lp.nav.guides'],
  ['/updates', 'lp.nav.updates'],
] as const

function isCurrent(barePath: string, path: string) {
  return barePath === path || barePath.startsWith(`${path}/`)
}

export function PublicHeader({
  'data-regression-region': regressionRegion,
}: {
  'data-regression-region'?: string
}) {
  const { t, locale } = useT()
  const { pathname } = useLocation()
  const barePath =
    pathname.replace(/^\/ja(?=\/|$)/, '').replace(/\/+$/, '') || '/'
  const items = PUBLIC_HEADER_ITEMS.map(([path, key]) => ({
    to: withLang(path, locale),
    label: t(key),
    current: isCurrent(barePath, path),
  }))
  const otherLocaleHref = withLang(barePath, locale === 'ja' ? 'en' : 'ja')
  return (
    <header
      data-slot="public-header"
      data-regression-region={regressionRegion}
      className="border-border bg-background/95 sticky top-0 z-[var(--z-topbar)] w-full border-b backdrop-blur-md"
    >
      <div className="max-w-guide-shell-max mx-auto flex h-14 items-center gap-2 px-4 sm:gap-4 sm:px-5 md:gap-7 md:px-8">
        <Link
          to={withLang('/', locale)}
          className="focus-visible:outline-ring flex items-center gap-2.5 rounded-[var(--r-sm)] text-base font-bold whitespace-nowrap no-underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <BrandMark size={24} aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Artifact Share</span>
        </Link>
        <nav
          aria-label={t('footer.colProduct')}
          className="text-muted-foreground hidden gap-6 text-sm whitespace-nowrap md:flex"
        >
          {items.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              aria-current={item.current ? 'page' : undefined}
              className="hover:text-foreground aria-[current=page]:text-foreground focus-visible:outline-ring rounded-[var(--r-sm)] no-underline focus-visible:outline-2 focus-visible:outline-offset-2 aria-[current=page]:font-semibold"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="flex-1" />
        <Link
          className="text-muted-foreground hover:text-foreground focus-visible:outline-ring rounded-[var(--r-sm)] text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 max-md:hidden"
          to={otherLocaleHref}
          lang={locale === 'ja' ? 'en' : 'ja'}
        >
          {locale === 'ja' ? 'English' : '日本語'}
        </Link>
        <Button
          asChild
          variant="outline"
          className="border-border-strong hover:bg-muted bg-transparent px-2.5 font-semibold sm:px-3.5"
        >
          <Link to="/sign-in">{t('lp.nav.login')}</Link>
        </Button>
        <Button asChild className="px-2.5 font-semibold sm:px-3.5">
          <Link to={withLang('/start', locale)}>{t('lp.nav.start')}</Link>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 md:hidden"
              aria-label={t('lp.nav.menu')}
            >
              <ListIcon size={20} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            {items.map((item) => (
              <DropdownMenuItem key={item.to} asChild>
                <Link
                  to={item.to}
                  aria-current={item.current ? 'page' : undefined}
                  className={cn(
                    'min-h-11',
                    item.current && 'text-foreground font-semibold',
                  )}
                >
                  {item.label}
                </Link>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem asChild>
              <Link
                to={otherLocaleHref}
                lang={locale === 'ja' ? 'en' : 'ja'}
                className="min-h-11"
              >
                {locale === 'ja' ? 'English' : '日本語'}
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}
