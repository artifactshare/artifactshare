import { useState } from 'react'

import { type Assistant, loadAssistants } from './api'
import { useLoad } from './hooks'

export const NAMES: Record<Assistant, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
}
const LAST = 'last-assistant'
let known: Assistant[] | undefined

export function useAssistants(): Assistant[] | undefined {
  const [assistants, setAssistants] = useState(known)
  const show = (next: Assistant[]) => {
    known = next
    setAssistants(next)
  }
  useLoad('assistants', loadAssistants, show, () => show([]))
  if (!assistants) return undefined
  const last = localStorage.getItem(LAST)
  return assistants.toSorted((a, b) => Number(b === last) - Number(a === last))
}

export const rememberAssistant = (assistant: Assistant) =>
  localStorage.setItem(LAST, assistant)
