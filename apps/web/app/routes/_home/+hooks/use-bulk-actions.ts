import { useCallback, useState } from 'react'

export const BULK_ACTION_LIMIT = 50

export type BulkResult = {
  succeeded: string[]
  failed: string[]
}

type BulkOptions = {
  notFoundIsSuccess?: boolean
  onProgress?: (done: number) => void
}

export type BulkProgress = { done: number; total: number }

export async function runBulkActions(
  ids: string[],
  operation: (id: string) => Promise<Response>,
  options: BulkOptions = {},
): Promise<BulkResult> {
  const result: BulkResult = { succeeded: [], failed: [] }
  for (const [index, id] of ids.entries()) {
    let response: Response
    try {
      response = await operation(id)
    } catch {
      result.failed.push(id)
      continue
    } finally {
      options.onProgress?.(index + 1)
    }
    if (response.ok || (response.status === 404 && options.notFoundIsSuccess)) {
      result.succeeded.push(id)
    } else {
      result.failed.push(id)
      if (response.status === 401 || response.status === 403) {
        result.failed.push(...ids.slice(index + 1))
        break
      }
    }
  }
  return result
}

export function useBulkActions(visibleIds?: string[]) {
  const [selected, setSelected] = useState<string[]>([])
  const [progress, setProgress] = useState<BulkProgress | null>(null)
  const busy = progress !== null

  const visibleKey = visibleIds ? visibleIds.join('\n') : null
  const [prevVisibleKey, setPrevVisibleKey] = useState(visibleKey)
  if (visibleKey !== prevVisibleKey && !busy) {
    setPrevVisibleKey(visibleKey)
    if (visibleIds) {
      const visible = new Set(visibleIds)
      setSelected((current) => current.filter((id) => visible.has(id)))
    }
  }

  const toggle = useCallback((id: string) => {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : [...current, id],
    )
  }, [])

  const clear = useCallback(() => setSelected([]), [])

  const run = useCallback(
    async (
      ids: string[],
      operation: (id: string) => Promise<Response>,
      options: { notFoundIsSuccess?: boolean } = {},
    ) => {
      setProgress({ done: 0, total: ids.length })
      try {
        const result = await runBulkActions(ids, operation, {
          ...options,
          onProgress: (done) => setProgress({ done, total: ids.length }),
        })
        const succeeded = new Set(result.succeeded)
        setSelected((current) => current.filter((id) => !succeeded.has(id)))
        return result
      } finally {
        setProgress(null)
      }
    },
    [],
  )

  return { selected, busy, progress, toggle, clear, run }
}
