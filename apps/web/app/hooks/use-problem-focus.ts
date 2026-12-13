import { useState } from 'react'

type ProblemTarget =
  | HTMLInputElement
  | HTMLTextAreaElement
  | HTMLButtonElement
  | null

export function useProblemFocus() {
  const [said, setSaid] = useState<{ text: string; count: number } | null>(null)
  const say = (text: string) =>
    setSaid((current) => ({ text, count: (current?.count ?? 0) + 1 }))
  return {
    announcement: said
      ? `${said.text}${said.count % 2 === 0 ? ' ' : ''}`
      : null,
    clear: () => setSaid(null),
    say,
    show(target: ProblemTarget, text: string, { select = false } = {}) {
      if (!target) return
      if (document.activeElement === target) say(text)
      else target.focus()
      if (select && target instanceof HTMLInputElement) target.select()
    },
  }
}
