import { type Language, setLanguage } from './language.ts'

export function showLanguage(language: Language) {
  document.documentElement.lang = language
  setLanguage(language)
}
