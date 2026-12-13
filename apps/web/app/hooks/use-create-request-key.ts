import { useState } from 'react'
import { useAdjustOnChange } from './use-adjust-on-change'
import { useHydrated } from './use-hydrated'

const newKey = () =>
  typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : undefined

export function useCreateRequestKey(landed?: object | null) {
  const [key, setKey] = useState(newKey)
  useAdjustOnChange(landed, (next) => {
    if (next) setKey(newKey())
  })
  return useHydrated() ? key : undefined
}
