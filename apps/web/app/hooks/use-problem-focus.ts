import type { SubmissionResult } from '@conform-to/react/future'
import { useCallback, useState } from 'react'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'

export type ProblemTarget =
  | HTMLInputElement
  | HTMLTextAreaElement
  | HTMLButtonElement
  | null

export function useProblemFocus() {
  const [said, setSaid] = useState<{ text: string; count: number } | null>(null)
  const say = useCallback(
    (text: string) =>
      setSaid((current) => ({ text, count: (current?.count ?? 0) + 1 })),
    [],
  )
  const show = useCallback(
    (target: ProblemTarget, text: string, { select = false } = {}) => {
      if (!target) return
      if (document.activeElement === target) say(text)
      else target.focus()
      if (select && target instanceof HTMLInputElement) target.select()
    },
    [say],
  )
  return {
    announcement: said
      ? `${said.text}${said.count % 2 === 0 ? ' ' : ''}`
      : null,
    clear: () => setSaid(null),
    say,
    show,
  }
}

export function useResultProblem(
  result: SubmissionResult<TKey[]> | null | undefined,
) {
  const { t } = useT()
  const key = result?.error?.formErrors?.[0]
  const text = key ? t(key) : null
  const problem = useProblemFocus()
  const { show } = problem
  const showOnArrival = useCallback(
    (target: HTMLButtonElement | null) => {
      if (result && text) show(target, text)
    },
    [result, text, show],
  )
  const revealOnArrival = useCallback(
    (message: HTMLElement | null) => {
      if (result && text) message?.scrollIntoView({ block: 'nearest' })
    },
    [result, text],
  )
  return {
    text,
    announcement: text ? problem.announcement : null,
    targetRef: showOnArrival,
    messageRef: revealOnArrival,
  }
}
