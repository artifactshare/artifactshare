import { useEffect, useEffectEvent } from 'react'

export function useDebouncedRequest<Result>(
  key: string | null,
  delayMs: number,
  request: (signal: AbortSignal) => Promise<Result>,
  {
    onResult,
    onError,
  }: {
    onResult?: (result: Result) => void
    onError?: (error: unknown) => void
  } = {},
) {
  const currentDelay = useEffectEvent(() => delayMs)
  const start = useEffectEvent(request)
  const deliver = useEffectEvent((result: Result) => onResult?.(result))
  const fail = useEffectEvent((error: unknown) => onError?.(error))
  useEffect(() => {
    if (key === null) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      void start(signal).then(
        (result) => {
          if (!signal.aborted) deliver(result)
        },
        (error: unknown) => {
          if (!signal.aborted) fail(error)
        },
      )
    }, currentDelay())
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key])
}
