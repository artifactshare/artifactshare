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
}

/**
 * The markup the app serves for one element: inside the locale provider `useT`
 * reads, and inside a data router so navigation-aware hooks resolve.
 */
export function renderLocaleMarkup(
  element: ReactElement,
  { locale, entries }: LocaleRenderOptions,
) {
  const router = createMemoryRouter([{ path: '*', element }], {
    initialEntries: entries ?? ['/'],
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
