import { ListIcon } from '@phosphor-icons/react'
import { Link, useLocation, useRouteLoaderData } from 'react-router'
import { BrandMark } from '@artifactshare/ui/brand-mark'
import { Button } from '@artifactshare/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import { useT } from '~/hooks/use-t'
import { isBlogPath } from '~/lib/blog'
import { withLang } from '~/lib/connect-link'
import { cn } from '@artifactshare/ui/utils'

const PUBLIC_HEADER_ITEMS = [
  ['/about', 'lp.nav.product', ['/about']],
  ['/pricing', 'lp.nav.pricing', ['/pricing']],
  ['/share-with-ai', 'lp.nav.useWithAi', ['/share-with-ai']],
  ['/guides', 'lp.nav.guides', ['/guides', '/start', '/connect']],
  ['/updates', 'lp.nav.updates', ['/updates']],
] as const

export const PUBLIC_MAIN_ID = 'main-content'

function isCurrent(barePath: string, sections: readonly string[]) {
  return sections.some(
    (path) => barePath === path || barePath.startsWith(`${path}/`),
  )
}

export function PublicHeader({
  'data-regression-region': regressionRegion,
}: {
  'data-regression-region'?: string
}) {
  const { t, locale } = useT()
  const { pathname } = useLocation()
  const signedIn = Boolean(useRouteLoaderData<{ user?: unknown }>('root')?.user)
  const barePath =
    pathname.replace(/^\/ja(?=\/|$)/, '').replace(/\/+$/, '') || '/'
  const items = PUBLIC_HEADER_ITEMS.map(([path, key, sections]) => ({
    to: withLang(path, locale),
    label: t(key),
    current: isCurrent(barePath, sections),
  }))
  const otherLocaleHref = withLang(
    isBlogPath(withLang(barePath, 'ja')) ? '/' : barePath,
    locale === 'ja' ? 'en' : 'ja',
  )
  return (
    <header
      data-slot="public-header"
      data-regression-region={regressionRegion}
      className="border-border bg-background/95 sticky top-0 z-[var(--z-topbar)] w-full border-b backdrop-blur-md"
    >
      <a
        href={`#${PUBLIC_MAIN_ID}`}
        className="bg-background text-foreground focus-visible:outline-ring sr-only rounded-[var(--r-sm)] text-sm font-semibold focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-10 focus:px-3 focus:py-2 focus-visible:outline-2"
      >
        {t('lp.nav.skip')}
      </a>
      <div className="max-w-guide-shell-max sm:max-tablet:gap-4 tablet:gap-7 mx-auto flex h-14 items-center gap-2 px-4 sm:px-5 md:px-8">
        <Link
          to={withLang('/', locale)}
          className="focus-visible:outline-ring flex items-center gap-2.5 rounded-[var(--r-sm)] text-base font-bold whitespace-nowrap no-underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <BrandMark size={24} aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Artifact Share</span>
        </Link>
        <nav
          aria-label={t('footer.colProduct')}
          className="text-muted-foreground tablet:flex hidden gap-6 text-sm whitespace-nowrap"
        >
          {items.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              aria-current={item.current ? 'page' : undefined}
              className="hover:text-foreground aria-[current=page]:text-foreground focus-visible:outline-ring rounded-[var(--r-sm)] no-underline focus-visible:outline-2 focus-visible:outline-offset-2 aria-[current=page]:underline aria-[current=page]:decoration-2 aria-[current=page]:underline-offset-8"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="flex-1" />
        <Link
          className="text-muted-foreground hover:text-foreground focus-visible:outline-ring max-tablet:hidden rounded-[var(--r-sm)] text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2"
          to={otherLocaleHref}
          lang={locale === 'ja' ? 'en' : 'ja'}
        >
          {locale === 'ja' ? 'English' : '日本語'}
        </Link>
        {signedIn ? (
          <Button
            asChild
            variant="outline"
            className="border-border-strong hover:bg-muted max-tablet:min-h-11 bg-transparent px-2.5 font-semibold sm:px-3.5"
          >
            <Link to="/">{t('lp.nav.home')}</Link>
          </Button>
        ) : (
          <>
            <Button
              asChild
              variant="outline"
              className="border-border-strong hover:bg-muted max-tablet:min-h-11 bg-transparent px-2.5 font-semibold sm:px-3.5"
            >
              <Link to="/sign-in">{t('lp.nav.login')}</Link>
            </Button>
            <Button
              asChild
              className="max-tablet:min-h-11 px-2.5 font-semibold sm:px-3.5"
            >
              <Link to={withLang('/start', locale)}>{t('lp.nav.start')}</Link>
            </Button>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="tablet:hidden size-11"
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
