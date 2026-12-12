import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createMemoryRouter,
  RouterProvider,
  type InitialEntry,
} from 'react-router'
import { LocaleProvider } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'

export type LocaleRenderOptions = {
  locale: Locale
  entries?: InitialEntry[]
  rootData?: Record<string, unknown>
}

/**
 * The markup the app serves for one element: inside the locale provider `useT`
 * reads, and inside a data router so navigation-aware hooks resolve.
 */
export function renderLocaleMarkup(
  element: ReactElement,
  { locale, entries, rootData }: LocaleRenderOptions,
) {
  const router = createMemoryRouter([{ id: 'root', path: '*', element }], {
    initialEntries: entries ?? ['/'],
    hydrationData: rootData ? { loaderData: { root: rootData } } : undefined,
  })
  try {
    return renderToStaticMarkup(
      <LocaleProvider locale={locale}>
        <RouterProvider router={router} />
      </LocaleProvider>,
    )
  } finally {
    router.dispose()
  }
}
