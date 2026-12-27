import { useSyncExternalStore, type CSSProperties } from 'react'

function subscribe(onChange: () => void) {
  const viewport = window.visualViewport
  viewport?.addEventListener('resize', onChange)
  viewport?.addEventListener('scroll', onChange)
  return () => {
    viewport?.removeEventListener('resize', onChange)
    viewport?.removeEventListener('scroll', onChange)
  }
}

function snapshot() {
  const viewport = window.visualViewport
  return viewport ? `${viewport.height}px ${viewport.offsetTop}px` : null
}

export function useVisibleArea(): CSSProperties | undefined {
  const area = useSyncExternalStore(subscribe, snapshot, () => null)
  if (!area) return undefined
  const [height, top] = area.split(' ')
  return {
    '--visible-height': height,
    '--visible-top': top,
  } as CSSProperties
}
