import { useState } from 'react'
import { useRevalidator } from 'react-router'
import type { RequestFailure } from '~/lib/json-request'
import { saveTitleOverride } from '~/lib/title-override'

export function useEditTitle(shareableId: string): {
  isEditing: boolean
  start: () => void
  stop: () => void
  save: (title: string | null) => Promise<RequestFailure | null>
} {
  const [editingId, setEditingId] = useState<string | null>(null)
  const revalidator = useRevalidator()
  return {
    isEditing: editingId === shareableId,
    start: () => setEditingId(shareableId),
    stop: () => setEditingId(null),
    save: async (title) => {
      const failure = await saveTitleOverride(shareableId, title)
      if (!failure) await revalidator.revalidate()
      return failure
    },
  }
}
