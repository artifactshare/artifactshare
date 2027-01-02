import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { glideTo, isInSight } from './keep-focus'

export function usePolling(
  load: () => unknown,
  ms: number | undefined,
  dropAnswers?: () => void,
) {
  const tick = useEffectEvent(() => void load())
  const drop = useEffectEvent(() => dropAnswers?.())
  // agent-allow(effect): the app has no event for these states, so the open screen keeps asking
  useEffect(() => {
    tick()
    if (ms === undefined) return () => drop()
    // agent-allow(timer): the interval is the polling itself
    const timer = setInterval(() => tick(), ms)
    return () => {
      drop()
      clearInterval(timer)
    }
  }, [ms])
}

export function useLoad<T>(
  key: number | string,
  load: () => Promise<T>,
  onLoaded: (loaded: T) => void,
  onFailed: (error: unknown) => void,
) {
  const start = useEffectEvent(load)
  const loaded = useEffectEvent(onLoaded)
  const failed = useEffectEvent(onFailed)
  // agent-allow(effect): reads a file of the app when a screen opens, and drops an answer that comes too late
  useEffect(() => {
    let isCurrent = true
    start().then(
      (value) => isCurrent && loaded(value),
      (error: unknown) => isCurrent && failed(error),
    )
    return () => {
      isCurrent = false
    }
  }, [key])
}

export function useOnReturn(
  key: number | string | undefined,
  look: () => unknown,
) {
  const run = useEffectEvent(() => void look())
  // agent-allow(effect): the user changes things in the browser, and the window tells only that it is back
  useEffect(() => {
    if (key === undefined) return
    const onFocus = () => run()
    onFocus()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [key])
}

export function useOnLeave(leave: () => void) {
  const run = useEffectEvent(leave)
  // agent-allow(effect): only an unmount tells that the user left the screen
  useEffect(() => () => run(), [])
}

export function useStaysTrue(value: boolean, ms: number): boolean {
  const [stayed, setStayed] = useState(false)
  // agent-allow(effect): time that passes is the only event here
  useEffect(() => {
    if (!value) return
    // agent-allow(timer): the delay is what the hook measures
    const timer = setTimeout(() => setStayed(true), ms)
    return () => {
      clearTimeout(timer)
      setStayed(false)
    }
  }, [value, ms])
  return stayed
}

export function useSubscription(
  subscribe: (onEvent: () => void) => () => void,
  onEvent: () => void,
) {
  const handle = useEffectEvent(onEvent)
  // agent-allow(effect): a subscription to events from outside React
  useEffect(() => subscribe(() => handle()), [subscribe])
}

export function useFollow(at: number, jumps: number) {
  const list = useRef<HTMLOListElement>(null)
  const last = useRef({ at: -1, jumps: -1 })
  // agent-allow(effect): only the drawn page tells whether the line that plays is in sight
  useEffect(() => {
    const before = last.current
    last.current = { at, jumps }
    const lines = list.current?.children
    const isBeforeFirst = at < 0 && jumps > 0
    const line = lines?.[isBeforeFirst ? 0 : at]
    if (!line || isInSight(line)) return
    const lineBefore = lines[before.at]
    if (before.jumps !== jumps) line.scrollIntoView({ block: 'center' })
    else if (lineBefore && isInSight(lineBefore)) glideTo(line)
  }, [at, jumps])
  return list
}

export function useKeys(onKey: (e: KeyboardEvent) => void) {
  const press = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
    onKey(e)
  })
  // agent-allow(effect): the keys work wherever the focus is, so the window hears them
  useEffect(() => {
    const listen = (e: KeyboardEvent) => press(e)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])
}

export const focusOnce = (element: HTMLElement | null) => element?.focus()
