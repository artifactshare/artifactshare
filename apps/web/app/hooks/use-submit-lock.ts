import { useRef, useState, type FormEvent } from 'react'
import { useAdjustOnChange } from './use-adjust-on-change'

type SubmitHandler = (event: FormEvent<HTMLFormElement>) => void

export function useSubmitLock(pending: boolean, result: unknown) {
  const [round, setRound] = useState(0)
  const nextRound = () => setRound((current) => current + 1)
  useAdjustOnChange(pending, nextRound)
  useAdjustOnChange(result, nextRound)
  const sentInRound = useRef<number | null>(null)
  return (onSubmit: SubmitHandler) => ({
    'aria-busy': pending || undefined,
    onSubmit: (event: FormEvent<HTMLFormElement>) => {
      onSubmit(event)
      if (event.defaultPrevented) return
      if (pending || sentInRound.current === round) event.preventDefault()
      else sentInRound.current = round
    },
  })
}
