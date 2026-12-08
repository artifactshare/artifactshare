import { t, type TKey } from '~/lib/i18n'
import { DEFAULT_LOCALE, isSupportedLocale } from '~/i18n/messages'

const APP_NAME = 'Artifact Share'

type TitleMatch = { id: string; loaderData?: unknown } | undefined

function rootLocale(matches: readonly TitleMatch[]) {
  const root = matches.find((match) => match?.id === 'root')?.loaderData
  const locale =
    root && typeof root === 'object' && 'locale' in root
      ? root.locale
      : undefined
  return isSupportedLocale(locale) ? locale : DEFAULT_LOCALE
}

export function pageTitle(name: string) {
  return [{ title: `${name} · ${APP_NAME}` }]
}

export function catalogPageTitle(
  matches: readonly TitleMatch[],
  key: TKey,
  vars?: Record<string, string>,
) {
  return pageTitle(t(rootLocale(matches), key, vars))
}

export function pageTitleMeta(key: TKey) {
  return ({ matches }: { matches: readonly TitleMatch[] }) =>
    catalogPageTitle(matches, key)
}

export function projectPageTitle(
  matches: readonly TitleMatch[],
  key: TKey,
  projectName: string | undefined,
) {
  return projectName
    ? pageTitle(`${t(rootLocale(matches), key)} · ${projectName}`)
    : []
}
