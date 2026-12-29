import type { KeyboardEvent } from 'react'

export const UNKNOWN = '未定'

export const isComposing = (e: KeyboardEvent) =>
  e.nativeEvent.isComposing || e.keyCode === 229
