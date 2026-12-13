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
  const [isEditing, setIsEditing] = useState(false)
  const revalidator = useRevalidator()
  return {
    isEditing,
    start: () => setIsEditing(true),
    stop: () => setIsEditing(false),
    save: async (title) => {
      const failure = await saveTitleOverride(shareableId, title)
      if (!failure) void revalidator.revalidate()
      return failure
    },
  }
}
