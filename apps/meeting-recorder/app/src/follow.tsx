import { useState } from 'react'

import { type Notes, type Todo, loadNotes, openTodos } from './api'
import { useLoad } from './hooks'
import { sinceText } from './format'
import { t } from './i18n/text.ts'

type Followed = {
  todos: Todo[]
  speakers: string[]
}
const NONE = 'none'
const NOTHING: Followed = { todos: [], speakers: [] }

export function useFollowed(
  meeting: number,
  notes: Notes | undefined,
): Followed | undefined {
  const [loaded, setLoaded] = useState<Followed & { id: number }>()
  const id = notes?.follows
  useLoad(
    id ?? NONE,
    async () => {
      if (!id) return undefined
      const [todos, { speakers }] = await Promise.all([
        openTodos(id, meeting),
        loadNotes(id),
      ])
      return { id, todos, speakers: speakers.filter((name) => name.trim()) }
    },
    setLoaded,
    (e) => {
      console.error(e)
      if (id) setLoaded({ id, ...NOTHING })
    },
  )
  if (!notes) return undefined
  if (!id) return NOTHING
  return loaded?.id === id ? loaded : undefined
}

export function OpenTodos({ todos }: { todos: Todo[] }) {
  if (todos.length === 0) return null
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">
        {t().previous.openTodos}{' '}
        <span className="text-faint ml-1 text-xs font-medium">
          {todos.length}
        </span>
      </h2>
      <ul className="border-divider border-t">
        {todos.map((todo, i) => (
          <li
            key={i}
            className="border-divider flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b py-2 text-sm"
          >
            <span>{todo.what}</span>
            <span className="text-faint text-xs">
              {t().previous.todoFacts(
                todo.who,
                todo.due,
                todo.since === null ? undefined : sinceText(todo.since),
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
