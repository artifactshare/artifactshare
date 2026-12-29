import { CaretDownIcon, MagnifyingGlassIcon } from '@phosphor-icons/react'
import {
  lazy,
  Suspense,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useRouteLoaderData } from 'react-router'
import { Button } from '@artifactshare/ui/button'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@artifactshare/ui/popover'
import { useDebouncedRequest } from '~/hooks/use-debounced-request'
import { useT } from '~/hooks/use-t'
import { responseJson } from '~/lib/response-json'
import { cn } from '@artifactshare/ui/utils'
import { guideFocusRingClassName } from './guide-styles'
import { settingsNavItem } from './menu-items'
import { AppMenuRow } from './menu-row'
import { NavMenu, NavMenuLink, type NavMenuData } from './nav-menu'

const importSearch = () => import('./search-palette')
const MenuSearchDialog = lazy(() =>
  importSearch().then((module) => ({ default: module.MenuSearchDialog })),
)

const HOVER_OPEN_MS = 150
const HOVER_CLOSE_MS = 300

type MenuState = 'closed' | 'hovered' | 'pinned'

function useNavMenuData() {
  const [data, setData] = useState<NavMenuData | null>(null)
  const [failed, setFailed] = useState(false)
  const loading = useRef(false)
  const load = () => {
    if (loading.current) return
    loading.current = true
    void importSearch().catch(() => undefined)
    void fetch('/api/nav-menu')
      .then((response) => {
        if (!response.ok) throw new Error('nav-menu')
        return responseJson<NavMenuData>(response)
      })
      .then((menu) => {
        setData(menu)
        setFailed(false)
      })
      .catch(() => setFailed(true))
      .finally(() => {
        loading.current = false
      })
  }
  return { data, failed, load }
}

function MenuSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-1">
      {['w-24', 'w-32', 'w-28', 'w-20', 'w-36', 'w-28'].map((width, index) => (
        <div
          key={index}
          className="tablet:min-h-8 flex min-h-11 items-center px-2 pointer-coarse:min-h-11"
        >
          <span
            className={cn(
              'bg-muted h-3 animate-pulse rounded-[var(--r-sm)] motion-reduce:animate-none',
              width,
            )}
          />
        </div>
      ))}
    </div>
  )
}

interface ViewerMenuProps {
  brand: ReactNode
  home: ReactNode
}

export function ViewerMenu(props: ViewerMenuProps) {
  const root = useRouteLoaderData<{ leftNav?: boolean }>('root')
  return root?.leftNav ? <LogoMenu {...props} /> : props.home
}

function LogoMenu({ brand, home }: ViewerMenuProps) {
  const { t } = useT()
  const { data, failed, load } = useNavMenuData()
  const [state, setState] = useState<MenuState>('closed')
  const [pointerInside, setPointerInside] = useState(false)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const openedByHover = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [search, setSearch] = useState<'unused' | 'open' | 'closed'>('unused')

  const hoverChange =
    pointerInside && state === 'closed'
      ? 'open'
      : !pointerInside && state === 'hovered'
        ? 'close'
        : null
  useDebouncedRequest(
    hoverChange,
    hoverChange === 'open' ? HOVER_OPEN_MS : HOVER_CLOSE_MS,
    () => Promise.resolve(hoverChange),
    {
      onResult: (change) => {
        if (change === 'open') {
          openedByHover.current = true
          if (data) load()
        }
        setState(change === 'open' ? 'hovered' : 'closed')
      },
    },
  )

  const close = () => {
    setPointerInside(false)
    setState('closed')
  }
  const pin = () => {
    openedByHover.current = false
    load()
    setState('pinned')
  }
  const openSearch = () => {
    close()
    setSearch('open')
  }
  const hoverHandlers = {
    onPointerEnter: (event: ReactPointerEvent) => {
      if (event.pointerType === 'touch' || event.buttons !== 0) return
      setPointerInside(true)
      if (!data) load()
    },
    onPointerLeave: () => setPointerInside(false),
  }

  const popover = (
    <Popover
      open={state !== 'closed'}
      onOpenChange={(open) => (open ? pin() : close())}
    >
      <PopoverAnchor asChild>
        <div
          ref={setAnchor}
          className="mr-1 inline-flex shrink-0 items-center"
          {...hoverHandlers}
        >
          <div className="flex pointer-coarse:hidden">{home}</div>
          <PopoverTrigger
            ref={trigger}
            className={cn(
              'text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground inline-flex h-7 min-w-6 cursor-pointer items-center justify-center rounded-[var(--r-sm)] border-0 bg-transparent p-0 text-sm font-semibold pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:gap-1',
              guideFocusRingClassName,
            )}
            onClick={(event) => {
              if (state !== 'hovered') return
              event.preventDefault()
              pin()
            }}
          >
            <span className="hidden items-center gap-1.5 pointer-coarse:inline-flex">
              {brand}
            </span>
            <span className="sr-only">{t('lp.nav.menu')}</span>
            <CaretDownIcon size={12} aria-hidden="true" />
          </PopoverTrigger>
        </div>
      </PopoverAnchor>
      {state === 'pinned' && anchor
        ? createPortal(
            <div
              data-viewer-menu-backdrop
              className="fixed inset-0 z-(--z-under-topbar)"
              aria-hidden="true"
            />,
            anchor.closest('header')?.parentElement ?? document.body,
          )
        : null}
      <PopoverContent
        align="start"
        aria-label={t('lp.nav.menu')}
        className="w-app-nav flex max-h-(--radix-popover-content-available-height) flex-col p-0"
        collisionPadding={8}
        onOpenAutoFocus={(event) => {
          if (openedByHover.current) event.preventDefault()
        }}
        onFocusOutside={(event) => {
          if (event.target instanceof HTMLIFrameElement) event.preventDefault()
        }}
        onCloseAutoFocus={(event) => {
          if (openedByHover.current || search === 'open') event.preventDefault()
        }}
        {...hoverHandlers}
      >
        <nav
          aria-label={t('lp.nav.menu')}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
            <div className="mb-1">
              <AppMenuRow
                icon={MagnifyingGlassIcon}
                label={t('pal.search')}
                onClick={openSearch}
              />
            </div>
            {data || failed ? (
              <>
                <NavMenu {...data} onNavigate={close} />
                {data ? null : (
                  <div role="alert" className="mt-2 px-2 text-sm">
                    <p className="text-muted-foreground m-0">
                      {t('home.railError')}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-2 pointer-coarse:min-h-11"
                      onClick={load}
                    >
                      {t('home.reload')}
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <MenuSkeleton label={t('vw.frameLoading')} />
            )}
          </div>
          <div className="border-divider border-t p-2">
            <NavMenuLink item={settingsNavItem} onNavigate={close} />
          </div>
        </nav>
      </PopoverContent>
    </Popover>
  )
  return (
    <>
      {popover}
      {search === 'unused' ? null : (
        <Suspense fallback={null}>
          <MenuSearchDialog
            open={search === 'open'}
            onClose={() => setSearch('closed')}
            returnFocusTo={trigger}
          />
        </Suspense>
      )}
    </>
  )
}
