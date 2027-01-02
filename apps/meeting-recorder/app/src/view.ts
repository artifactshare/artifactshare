import { useState } from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- the tab has to be on the page before it scrolls back to where the user was, and the app has no view transitions
import { flushSync } from 'react-dom'

export const TABS = ['minutes', 'transcript', 'memo'] as const
export type Tab = (typeof TABS)[number]
export type Left = { tab: Exclude<Tab, 'transcript'>; scroll: number }
type View = { tab: Tab; left?: Left }

const START: View = { tab: 'minutes' }

export function useView() {
  const [{ tab, left }, setView] = useState(START)
  const open = (next: Tab = START.tab) => setView({ tab: next })
  const goBack = ({ tab: before, scroll }: Left) => {
    flushSync(() => open(before))
    document.querySelector('main')?.scrollTo({ top: scroll })
  }
  return {
    tab,
    left,
    open,
    choose: (next: Tab) => (next === left?.tab ? goBack(left) : open(next)),
    visitTranscript: () => {
      if (tab === 'transcript') return
      const scroll = document.querySelector('main')?.scrollTop ?? 0
      setView({ tab: 'transcript', left: { tab, scroll } })
    },
    goBack,
  }
}
