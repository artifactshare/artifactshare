import { useState } from 'react'

export function useAdjustOnChange<Value>(
  value: Value,
  adjust: (value: Value) => void,
) {
  const [seen, setSeen] = useState(value)
  if (!Object.is(seen, value)) {
    setSeen(value)
    adjust(value)
  }
}
