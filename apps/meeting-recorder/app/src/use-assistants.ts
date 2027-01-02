import { useState } from 'react'

import { type Assistant, loadAssistants } from './api'
import { useLoad } from './hooks'

export const NAMES: Record<Assistant, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  antigravity: 'Antigravity',
  grok: 'Grok',
  opencode: 'OpenCode',
}
const USUAL = 'last-assistant'
let known: Assistant[] | undefined

export function useAssistants(): Assistant[] | undefined {
  const [assistants, setAssistants] = useState(known)
  const show = (next: Assistant[]) => {
    known = next
    setAssistants(next)
  }
  useLoad('assistants', loadAssistants, show, () => show([]))
  return assistants && usualFirst(assistants)
}

export function usualFirst(assistants: Assistant[]): Assistant[] {
  const usual = localStorage.getItem(USUAL)
  return assistants.toSorted(
    (a, b) => Number(b === usual) - Number(a === usual),
  )
}

export const keepUsual = (assistant: Assistant) =>
  localStorage.setItem(USUAL, assistant)
