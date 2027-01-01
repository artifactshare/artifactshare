import { useSyncExternalStore } from 'react'

import type { Assistant, Minutes } from './api'
import { textsOf } from './questions'

const SECTIONS = ['overview', 'decisions', 'todos', 'topics'] as const

export type Change = { before: Minutes; after: Minutes }
export type Talk = {
  draft: string
  assistant?: Assistant
  asked?: string
  say?: string
  change?: Change
  isOwnChange: boolean
  hasFailed: boolean
  isUnseen: boolean
}

const NOTHING: Talk = {
  draft: '',
  isOwnChange: false,
  hasFailed: false,
  isUnseen: false,
}

// agent-allow(comment): an answer takes minutes, and the user is in another meeting by then
let talks: ReadonlyMap<number, Talk> = new Map()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useTalks = () => useSyncExternalStore(subscribe, () => talks)
export const talkOf = (id: number) => talks.get(id) ?? NOTHING

export function noteTalk(id: number, part: Partial<Talk>) {
  talks = new Map(talks).set(id, { ...talkOf(id), ...part })
  for (const listener of listeners) listener()
}

const isSame = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b)

export const changedSections = ({ before, after }: Change) =>
  SECTIONS.filter((name) => !isSame(before[name], after[name]))

// agent-allow(comment): a section that the user changed since the answer stays as it is
export const restorable = (now: Minutes, change: Change) =>
  changedSections(change).filter((name) =>
    isSame(now[name], change.after[name]),
  )

export function restored(now: Minutes, change: Change): Minutes {
  const sections = restorable(now, change)
  return {
    ...now,
    ...Object.fromEntries(sections.map((name) => [name, change.before[name]])),
  }
}

export function changedIn({ before, after }: Change): string[] {
  const known = new Set(textsOf(before))
  const earlier = new Map(before.todos.map((todo) => [todo.key, todo]))
  const inTodos = after.todos.flatMap((todo) => {
    const was = earlier.get(todo.key)
    if (!was) return []
    return [
      ...(was.done === todo.done ? [] : [todo.what]),
      ...(['who', 'due'] as const)
        .filter((part) => was[part] !== todo[part])
        .map((part) => `${todo.key} ${part}`),
    ]
  })
  return [
    ...new Set([
      ...textsOf(after).filter((text) => text !== '' && !known.has(text)),
      ...inTodos,
    ]),
  ]
}

const pointsOf = ({ topics }: Minutes) =>
  topics.flatMap((topic) => [topic.title, ...topic.points])

// agent-allow(comment): a text that another one took the place of is marked there, so only a loss is told
function lost(before: string[], after: string[]): string[] {
  const [old, now] = [new Set(before), new Set(after)]
  const gone = before.filter((text) => !now.has(text))
  const added = after.filter((text) => !old.has(text))
  return gone.length > added.length ? gone : []
}

export function removedIn({ before, after }: Change): string[] {
  const keys = new Set(after.todos.map((todo) => todo.key))
  return [
    ...lost(
      before.decisions.map((d) => d.text),
      after.decisions.map((d) => d.text),
    ),
    ...before.todos.filter((t) => !keys.has(t.key)).map((t) => t.what),
    ...lost(pointsOf(before), pointsOf(after)),
  ].filter((text) => text !== '')
}
