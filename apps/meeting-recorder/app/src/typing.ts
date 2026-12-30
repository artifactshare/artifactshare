import type { KeyboardEvent } from 'react'

export const isComposing = (e: KeyboardEvent) =>
  e.nativeEvent.isComposing || e.keyCode === 229
