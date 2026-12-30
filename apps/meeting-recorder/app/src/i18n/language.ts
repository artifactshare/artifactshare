import { useSyncExternalStore } from 'react'

export type Language = 'ja' | 'en'
export const LANGUAGES: { id: Language; name: string }[] = [
  { id: 'ja', name: '日本語' },
  { id: 'en', name: 'English' },
]

let current: Language = 'ja'
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const language = () => current
export const useLanguage = () => useSyncExternalStore(subscribe, language)

export function setLanguage(next: Language) {
  current = next
  for (const listener of listeners) listener()
}

export const languageOfBrowser = (): Language =>
  navigator.language.startsWith('ja') ? 'ja' : 'en'
