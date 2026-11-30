import { PARENT_MESSAGE_SOURCE } from '@artifactshare/viewer-kit/reporter-constants'
import { isAppTheme, type AppTheme } from '../../lib/app-theme'
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  type Locale,
} from '../../i18n/messages'

export type ViewerPreferences = { locale: Locale; theme: AppTheme }

export const DEFAULT_VIEWER_PREFERENCES: ViewerPreferences = {
  locale: DEFAULT_LOCALE,
  theme: 'system',
}

const KIND = 'viewer-preferences'

export function viewerPreferencesMessage(preferences: ViewerPreferences) {
  return {
    source: PARENT_MESSAGE_SOURCE,
    kind: KIND,
    locale: preferences.locale,
    theme: preferences.theme,
  } as const
}

export function parseViewerPreferencesMessage(
  data: unknown,
): ViewerPreferences | null {
  if (!data || typeof data !== 'object') return null
  const message = data as Record<string, unknown>
  if (message.source !== PARENT_MESSAGE_SOURCE || message.kind !== KIND)
    return null
  if (!isSupportedLocale(message.locale) || !isAppTheme(message.theme))
    return null
  return { locale: message.locale, theme: message.theme }
}
