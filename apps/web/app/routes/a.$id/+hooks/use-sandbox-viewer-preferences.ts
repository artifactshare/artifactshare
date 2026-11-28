import { useCallback, useEffect } from 'react'
import { DEFAULT_APP_THEME, isAppTheme } from '~/lib/app-theme'
import { type Locale } from '~/i18n/messages'
import { type SandboxLoadState } from '~/lib/sandbox-frame-state'
import { viewerPreferencesMessage } from '~/viewers/shared/preferences'

export type SandboxViewerPreferencesInput = {
  frameRef: { current: HTMLIFrameElement | null }
  enabled: boolean
  loadState: SandboxLoadState
  trustedMessageOrigin: string
  locale: Locale
}

export type SandboxViewerPreferences = {
  send: () => void
}

export function useSandboxViewerPreferences({
  frameRef,
  enabled,
  loadState,
  trustedMessageOrigin,
  locale,
}: SandboxViewerPreferencesInput): SandboxViewerPreferences {
  const send = useCallback(() => {
    if (!enabled) return
    const theme = document.documentElement.dataset.theme
    frameRef.current?.contentWindow?.postMessage(
      viewerPreferencesMessage({
        locale,
        theme: isAppTheme(theme) ? theme : DEFAULT_APP_THEME,
      }),
      trustedMessageOrigin,
    )
  }, [enabled, frameRef, locale, trustedMessageOrigin])

  useEffect(() => {
    if (!enabled || loadState !== 'ready') return
    send()
    const observer = new MutationObserver(send)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => observer.disconnect()
  }, [enabled, loadState, send])

  return { send }
}
