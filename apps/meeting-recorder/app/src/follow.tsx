import { Field, FieldLabel } from '@artifactshare/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import { useState } from 'react'

import {
  type Meeting,
  type Notes,
  type Todo,
  loadNotes,
  openTodos,
} from './api'
import { type Access, sameCompany } from './companies'
import { useLoad } from './hooks'
import { sinceText, startedAt, titleOf } from './format'

type Followed = {
  todos: Todo[]
  speakers: string[]
}
const NONE = 'none'
const NOTHING: Followed = { todos: [], speakers: [] }

export function useFollowed(notes: Notes | undefined): Followed | undefined {
  const [loaded, setLoaded] = useState<Followed & { id: number }>()
  const id = notes?.follows
  useLoad(
    id ?? NONE,
    async () => {
      if (!id) return undefined
      const [todos, { speakers }] = await Promise.all([
        openTodos(id),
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

export function FollowField({
  meeting,
  meetings,
  access,
  notes,
  onChange,
}: {
  meeting: Meeting
  meetings: Meeting[]
  access: Access
  notes: Notes | undefined
  onChange: (part: Pick<Notes, 'follows' | 'title'>) => void
}) {
  const earlier = sameCompany(meetings, access).filter(
    (m) => m.id < meeting.id && m.status.state === 'transcribed',
  )
  if (!notes || access.mustChoose || earlier.length === 0) return null
  const choose = (follows: number | null) => {
    const title = earlier.find((m) => m.id === follows)?.title ?? ''
    onChange({ follows, title: notes.title.trim() ? notes.title : title })
  }
  const chosen = earlier.some((m) => m.id === notes.follows)
    ? String(notes.follows)
    : NONE
  return (
    <Field orientation="horizontal" className="mt-3 w-auto min-w-0">
      <FieldLabel
        htmlFor="follow"
        className="text-muted-foreground flex-none! shrink-0 whitespace-nowrap"
      >
        前回の会議
      </FieldLabel>
      <Select value={chosen} onValueChange={(id) => choose(Number(id) || null)}>
        <SelectTrigger id="follow" className="max-w-full min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          <SelectItem value={NONE}>なし</SelectItem>
          {earlier.map((m) => (
            <SelectItem key={m.id} value={String(m.id)}>
              {m.title.trim()
                ? `${startedAt(m.id)} ${titleOf(m)}`
                : startedAt(m.id)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

export function OpenTodos({ todos }: { todos: Todo[] }) {
  if (todos.length === 0) return null
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">
        前回までのやること{' '}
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
              担当 {todo.who}、期限 {todo.due}
              {todo.since !== null && `、${sinceText(todo.since)}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
