import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { IconButton } from '@artifactshare/ui/icon-button'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { cn } from '@artifactshare/ui/utils'
import { CheckIcon, PlusIcon, XIcon } from '@phosphor-icons/react'
import { type ReactNode, createContext, use, useRef } from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- the new field has to exist before it gets the focus, and the app has no view transitions
import { flushSync } from 'react-dom'
import { toast } from 'sonner'

import type { Minutes, Question } from './api'
import {
  confirmed,
  dueChoices,
  needsCheck,
  secondsAt,
  sinceText,
} from './format'
import { useOnLeave } from './hooks'
import { Facts, Heading, Hint } from './parts'
import { type Doubt, Pick } from './pick'
import { PlayFrom } from './player'
import { isAbout } from './questions'
import { UNKNOWN, isComposing } from './typing'

type Change = (change: (minutes: Minutes) => Minutes) => void
type Topic = Minutes['topics'][number]

type Marks = { open: Question[]; current?: Question; changed: string[] }
const Marked = createContext<Marks>({ open: [], changed: [] })

const doubtOf = (
  { open, current }: Marks,
  isHere: (question: Question) => boolean,
): Doubt | undefined => {
  if (current && isHere(current)) return 'asked'
  return open.some(isHere) ? 'open' : undefined
}

const UNDO_MS = 8000
const UNDO = 'undo'

const inserted = <T,>(list: T[], at: number, item: T) =>
  list.toSpliced(at, 0, item)
const without = <T,>(list: T[], at: number) => list.toSpliced(at, 1)
const changed = <T,>(list: T[], at: number, part: Partial<T>) =>
  list.map((item, i) => (i === at ? { ...item, ...part } : item))

const isDoubtful = (todo: Minutes['todos'][number]) =>
  [todo.what, todo.who, todo.due].some(needsCheck)

type Section = {
  minutes: Minutes
  locked: boolean
  onChange: Change
  onRemove: (
    text: string,
    field: string,
    change: Parameters<Change>[0],
    back: Parameters<Change>[0],
  ) => void
  onGo: (field: string, change: Parameters<Change>[0]) => void
  onPlay: ((seconds: number) => void) | undefined
}

export function MinutesEditor({
  minutes,
  people,
  marks,
  locked,
  onChange,
  onPlay,
}: {
  minutes: Minutes
  people: string[]
  marks: Marks
  locked: boolean
  onChange: Change
  onPlay: ((seconds: number) => void) | undefined
}) {
  const root = useRef<HTMLDivElement>(null)
  useOnLeave(() => void toast.dismiss(UNDO))

  const onGo: Section['onGo'] = (name, change) => {
    flushSync(() => onChange(change))
    const field = root.current?.querySelector<HTMLTextAreaElement>(
      `[data-field="${name}"]`,
    )
    field?.focus()
    field?.setSelectionRange(field.value.length, field.value.length)
  }
  const onRemove: Section['onRemove'] = (text, field, change, back) => {
    onGo(field, change)
    toast(text, {
      id: UNDO,
      duration: UNDO_MS,
      action: { label: '元に戻す', onClick: () => onChange(back) },
    })
  }
  const section = { minutes, locked, onChange, onRemove, onGo, onPlay }

  return (
    <Marked value={marks}>
      <div className="flex flex-col gap-8" ref={root}>
        <div className="flex flex-col gap-4">
          <CheckBar minutes={minutes} root={root} />
          <Row
            flagged={needsCheck(minutes.overview)}
            locked={locked}
            onConfirm={() =>
              onChange((m) => ({ ...m, overview: confirmed(m.overview) }))
            }
          >
            <Text
              field="overview"
              label="要点"
              value={minutes.overview}
              locked={locked}
              onChange={(overview) => onChange((m) => ({ ...m, overview }))}
            />
          </Row>
        </div>
        <Decisions {...section} />
        <Todos {...section} people={people} />
        <Topics {...section} />
      </div>
    </Marked>
  )
}

function Time({
  at,
  onPlay,
}: {
  at: string | null
  onPlay: Section['onPlay']
}) {
  const seconds = at ? secondsAt(at) : undefined
  return seconds === undefined ? null : (
    <PlayFrom seconds={seconds} onPlay={onPlay} />
  )
}

function Decisions({
  minutes,
  locked,
  onChange,
  onRemove,
  onGo,
  onPlay,
}: Section) {
  const setDecision = (i: number, text: string) =>
    onChange((m) => ({ ...m, decisions: changed(m.decisions, i, { text }) }))
  const addDecision = (i: number) =>
    onGo(`decision-${i}`, (m) => ({
      ...m,
      decisions: inserted(m.decisions, i, { text: '', at: null }),
    }))
  const dropDecision = (m: Minutes, i: number) => ({
    ...m,
    decisions: without(m.decisions, i),
  })

  return (
    <section>
      <Heading className="mb-2">決まったこと</Heading>
      {locked && minutes.decisions.length === 0 && <Facts>ありません</Facts>}
      <ul className="border-divider border-t">
        {minutes.decisions.map((decision, i) => (
          <li key={i} className="border-divider border-b py-1.5">
            <Row
              name={`決まったこと ${i + 1}`}
              time={<Time at={decision.at} onPlay={onPlay} />}
              flagged={needsCheck(decision.text)}
              locked={locked}
              onConfirm={() => setDecision(i, confirmed(decision.text))}
              onRemove={() =>
                onRemove(
                  '決まったことを削除しました',
                  `decision-${Math.max(0, i - 1)}`,
                  (m) => dropDecision(m, i),
                  (m) => ({
                    ...m,
                    decisions: inserted(m.decisions, i, decision),
                  }),
                )
              }
            >
              <Text
                field={`decision-${i}`}
                label={`決まったこと ${i + 1}`}
                value={decision.text}
                placeholder="決まったことを入力"
                locked={locked}
                onChange={(text) => setDecision(i, text)}
                onEnter={() => addDecision(i + 1)}
                onEmpty={() =>
                  onGo(`decision-${Math.max(0, i - 1)}`, (m) =>
                    dropDecision(m, i),
                  )
                }
              />
            </Row>
          </li>
        ))}
      </ul>
      {!locked && (
        <AddButton onClick={() => addDecision(minutes.decisions.length)}>
          決まったことを追加
        </AddButton>
      )}
    </section>
  )
}

function Todos({
  minutes,
  people,
  locked,
  onChange,
  onRemove,
  onGo,
  onPlay,
}: Section & { people: string[] }) {
  const setTodo = (i: number, part: Partial<Minutes['todos'][number]>) =>
    onChange((m) => ({ ...m, todos: changed(m.todos, i, part) }))
  const addTodo = (i: number) =>
    onGo(`todo-${i}`, (m) => ({
      ...m,
      todos: inserted(m.todos, i, {
        what: '',
        who: UNKNOWN,
        due: UNKNOWN,
        at: null,
        key: crypto.randomUUID(),
        done: false,
        done_in: null,
        since: null,
      }),
    }))
  const dropTodo = (m: Minutes, i: number) => ({
    ...m,
    todos: without(m.todos, i),
  })

  const doubts = use(Marked)
  const doubtIn = (key: string, part: 'who' | 'due') =>
    doubtOf(doubts, ({ todo }) => todo?.key === key && todo.part === part)
  const names = [
    ...new Set([...people, ...minutes.todos.map((todo) => todo.who)]),
  ]
  const who = names
    .filter((name) => name !== UNKNOWN && !needsCheck(name))
    .map((name) => ({ label: name, value: name }))
  const due = dueChoices()
  const hasDoubt = !locked && minutes.todos.some(isDoubtful)

  return (
    <section>
      <Heading className="mb-2">やること</Heading>
      {locked && minutes.todos.length === 0 && <Facts>ありません</Facts>}
      {minutes.todos.length > 0 && (
        <table className="block w-full @[580px]:table @[580px]:table-fixed">
          <thead className="sr-only @[580px]:not-sr-only @[580px]:table-header-group">
            <tr className="text-faint text-left text-xs">
              <th scope="col" className="pb-1 pl-7 font-normal">
                内容
              </th>
              <th scope="col" className="w-22 pb-1 font-normal">
                担当
              </th>
              <th scope="col" className="w-37 pb-1 font-normal">
                期限
              </th>
              <th
                scope="col"
                className={cn('pb-1', hasDoubt ? 'w-50' : 'w-26')}
              >
                <span className="sr-only">時刻と操作</span>
              </th>
            </tr>
          </thead>
          <tbody className="border-divider block border-t @[580px]:table-row-group">
            {minutes.todos.map((todo, i) => {
              const flagged = isDoubtful(todo)
              return (
                <tr
                  key={i}
                  data-check={flagged || undefined}
                  className="group/row border-divider flex flex-wrap items-center border-b py-1.5 @[580px]:table-row @[580px]:align-top"
                >
                  <td className="w-full @[580px]:w-auto @[580px]:py-1.5">
                    <div className="flex items-start gap-3">
                      <Checkbox
                        className="mt-2"
                        aria-label={`やること ${i + 1} を完了にする`}
                        title="完了"
                        checked={todo.done}
                        disabled={locked}
                        onCheckedChange={(done) =>
                          setTodo(i, { done: done === true })
                        }
                      />
                      <Text
                        field={`todo-${i}`}
                        label={`やること ${i + 1}`}
                        value={todo.what}
                        className={
                          todo.done
                            ? 'text-muted-foreground line-through'
                            : undefined
                        }
                        placeholder="やることを入力"
                        locked={locked}
                        onChange={(what) => setTodo(i, { what })}
                        onEnter={() => addTodo(i + 1)}
                        onEmpty={() =>
                          onGo(`todo-${Math.max(0, i - 1)}`, (m) =>
                            dropTodo(m, i),
                          )
                        }
                      />
                    </div>
                    {todo.since !== null && (
                      <Facts className="pl-7">{sinceText(todo.since)}</Facts>
                    )}
                  </td>
                  <td className="pl-7 @[580px]:py-2 @[580px]:pl-0">
                    <Pick
                      label="担当"
                      value={todo.who}
                      doubt={doubtIn(todo.key, 'who')}
                      isNew={doubts.changed.includes(`${todo.key} who`)}
                      choices={who}
                      disabled={locked}
                      onChange={(v) => setTodo(i, { who: v })}
                    />
                  </td>
                  <td className="pl-3 @[580px]:py-2 @[580px]:pl-0">
                    <Pick
                      label="期限"
                      value={todo.due}
                      doubt={doubtIn(todo.key, 'due')}
                      isNew={doubts.changed.includes(`${todo.key} due`)}
                      choices={due}
                      withDate
                      disabled={locked}
                      onChange={(v) => setTodo(i, { due: v })}
                    />
                  </td>
                  <td className="ml-auto @[580px]:py-1.5">
                    <Tools
                      name={`やること ${i + 1}`}
                      time={<Time at={todo.at} onPlay={onPlay} />}
                      flagged={flagged}
                      locked={locked}
                      onConfirm={() =>
                        setTodo(i, {
                          what: confirmed(todo.what),
                          who: confirmed(todo.who),
                          due: confirmed(todo.due),
                        })
                      }
                      onRemove={() =>
                        onRemove(
                          'やることを削除しました',
                          `todo-${Math.max(0, i - 1)}`,
                          (m) => dropTodo(m, i),
                          (m) => ({
                            ...m,
                            todos: inserted(m.todos, i, todo),
                          }),
                        )
                      }
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {!locked && (
        <AddButton onClick={() => addTodo(minutes.todos.length)}>
          やることを追加
        </AddButton>
      )}
    </section>
  )
}

function Topics({
  minutes,
  locked,
  onChange,
  onRemove,
  onGo,
  onPlay,
}: Section) {
  const inTopic = (m: Minutes, i: number, change: (topic: Topic) => Topic) => ({
    ...m,
    topics: m.topics.map((topic, j) => (j === i ? change(topic) : topic)),
  })
  const setPoint = (i: number, j: number, text: string) =>
    onChange((m) =>
      inTopic(m, i, (t) => ({ ...t, points: t.points.with(j, text) })),
    )
  const addPoint = (i: number, j: number) =>
    onGo(`point-${i}-${j}`, (m) =>
      inTopic(m, i, (t) => ({ ...t, points: inserted(t.points, j, '') })),
    )
  const dropPoint = (m: Minutes, i: number, j: number) =>
    inTopic(m, i, (t) => ({ ...t, points: without(t.points, j) }))

  return (
    <section>
      <Heading className="mb-2">話したこと</Heading>
      <div className="flex flex-col gap-4">
        {minutes.topics.map((topic, i) => (
          <section key={i}>
            <Row
              name={`話題 ${i + 1}`}
              time={<Time at={topic.at} onPlay={onPlay} />}
              flagged={needsCheck(topic.title)}
              locked={locked}
              onConfirm={() =>
                onChange((m) =>
                  inTopic(m, i, (t) => ({ ...t, title: confirmed(t.title) })),
                )
              }
              onRemove={() =>
                onRemove(
                  '話題を削除しました',
                  `topic-${Math.max(0, i - 1)}`,
                  (m) => ({ ...m, topics: without(m.topics, i) }),
                  (m) => ({ ...m, topics: inserted(m.topics, i, topic) }),
                )
              }
            >
              <h3 className="flex min-w-0 flex-1">
                <Text
                  field={`topic-${i}`}
                  label={`話題 ${i + 1}`}
                  value={topic.title}
                  className="font-semibold"
                  placeholder="話題を入力"
                  locked={locked}
                  onChange={(title) =>
                    onChange((m) => inTopic(m, i, (t) => ({ ...t, title })))
                  }
                  onEnter={() => addPoint(i, 0)}
                />
              </h3>
            </Row>
            <ul className="marker:text-faint list-disc pl-7">
              {topic.points.map((point, j) => (
                <li key={j}>
                  <Row
                    name={`話題 ${i + 1} の ${j + 1} 行目`}
                    flagged={needsCheck(point)}
                    locked={locked}
                    onConfirm={() => setPoint(i, j, confirmed(point))}
                    onRemove={() =>
                      onRemove(
                        '話したことを削除しました',
                        j > 0 ? `point-${i}-${j - 1}` : `topic-${i}`,
                        (m) => dropPoint(m, i, j),
                        (m) =>
                          inTopic(m, i, (t) => ({
                            ...t,
                            points: inserted(t.points, j, point),
                          })),
                      )
                    }
                  >
                    <Text
                      field={`point-${i}-${j}`}
                      label={`話題 ${i + 1} の ${j + 1} 行目`}
                      value={point}
                      placeholder="話したことを入力"
                      locked={locked}
                      onChange={(text) => setPoint(i, j, text)}
                      onEnter={() => addPoint(i, j + 1)}
                      onEmpty={() =>
                        onGo(
                          j > 0 ? `point-${i}-${j - 1}` : `topic-${i}`,
                          (m) => dropPoint(m, i, j),
                        )
                      }
                    />
                  </Row>
                </li>
              ))}
            </ul>
            {!locked && (
              <div className="pl-7">
                <AddButton onClick={() => addPoint(i, topic.points.length)}>
                  話したことを追加
                </AddButton>
              </div>
            )}
          </section>
        ))}
      </div>
      {!locked && (
        <AddButton
          onClick={() =>
            onGo(`topic-${minutes.topics.length}`, (m) => ({
              ...m,
              topics: [...m.topics, { title: '', points: [], at: null }],
            }))
          }
        >
          話題を追加
        </AddButton>
      )}
    </section>
  )
}

function CheckBar({
  minutes,
  root,
}: {
  minutes: Minutes
  root: { current: HTMLElement | null }
}) {
  const last = useRef<Element>(undefined)
  const count = [
    minutes.overview,
    ...minutes.decisions.map((d) => d.text),
    ...minutes.todos.map((t) => [t.what, t.who, t.due].find(needsCheck) ?? ''),
    ...minutes.topics.flatMap((t) => [t.title, ...t.points]),
  ].filter(needsCheck).length
  if (count === 0) return null
  const goOn = () => {
    const places = [...(root.current?.querySelectorAll('[data-check]') ?? [])]
    const place =
      places[(places.indexOf(last.current as Element) + 1) % places.length]
    if (!place) return
    last.current = place
    place.scrollIntoView({ block: 'center' })
    place.querySelector<HTMLElement>('textarea')?.focus({ preventScroll: true })
  }
  return (
    <NoticeBanner kind="warning">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p aria-live="polite" className="min-w-0 flex-1 basis-56">
          AI が書いた内容に、不確かなところが {count}{' '}
          か所あります。時刻を押すと、音声で確認できます
        </p>
        <Button variant="outline" size="sm" onClick={goOn}>
          順に見る
        </Button>
      </div>
    </NoticeBanner>
  )
}

function Row({
  children,
  ...tools
}: { children: ReactNode } & Parameters<typeof Tools>[0]) {
  return (
    <div
      className="group/row flex items-start gap-3"
      data-check={tools.flagged || undefined}
    >
      {children}
      <Tools {...tools} />
    </div>
  )
}

function Tools({
  name,
  time,
  flagged,
  locked,
  onConfirm,
  onRemove,
}: {
  name?: string
  time?: ReactNode
  flagged: boolean
  locked: boolean
  onConfirm: () => void
  onRemove?: () => void
}) {
  return (
    <div className="flex shrink-0 items-center justify-end gap-1 pt-1">
      {flagged && !locked && (
        <Button
          variant="outline"
          size="xs"
          onClick={onConfirm}
          title="「要確認」の印を外す"
        >
          <CheckIcon aria-hidden="true" />
          確認済みにする
        </Button>
      )}
      {time}
      {onRemove && !locked && (
        <Hint label="削除">
          <IconButton
            icon={XIcon}
            size="sm"
            className="text-faint pointer-fine:opacity-0 pointer-fine:group-focus-within/row:opacity-100 pointer-fine:group-hover/row:opacity-100"
            aria-label={`${name}を削除`}
            onClick={onRemove}
          />
        </Hint>
      )}
    </div>
  )
}

function Text({
  field,
  label,
  value,
  className,
  placeholder,
  locked,
  onChange,
  onEnter,
  onEmpty,
}: {
  field: string
  label: string
  value: string
  className?: string
  placeholder?: string
  locked: boolean
  onChange: (text: string) => void
  onEnter?: () => void
  onEmpty?: () => void
}) {
  const marks = use(Marked)
  const doubt = doubtOf(marks, (question) => isAbout(question, value))
  const isNew = marks.changed.includes(value)
  return (
    <span
      className={cn(
        '-ml-2 grid min-w-0 flex-1 text-base leading-(--lh-prose) wrap-anywhere after:invisible after:col-start-1 after:row-start-1 after:px-2 after:py-0.5 after:whitespace-pre-wrap after:content-[attr(data-text)]',
        className,
      )}
      data-text={`${value || placeholder} `}
    >
      <textarea
        className={cn(
          'placeholder:text-faint focus:ring-ring/50 col-start-1 row-start-1 m-0 min-w-0 resize-none overflow-hidden rounded-[var(--r-sm)] bg-transparent px-2 py-0.5 wrap-anywhere text-inherit transition-colors duration-(--duration-base) outline-none [font:inherit] focus:ring-3',
          !locked && 'hover:bg-accent focus:bg-transparent',
          isNew && 'bg-link-soft',
          doubt === 'open' && 'bg-search-highlight/50',
          (doubt === 'asked' || needsCheck(value)) && 'bg-search-highlight',
        )}
        data-field={field}
        data-new={isNew || undefined}
        data-asked={doubt === 'asked' || undefined}
        aria-label={label}
        rows={1}
        value={value}
        placeholder={placeholder}
        readOnly={locked}
        onChange={(e) =>
          onChange(
            onEnter ? e.target.value.replace(/\s*\n\s*/g, ' ') : e.target.value,
          )
        }
        onKeyDown={(e) => {
          if (locked || isComposing(e)) return
          if (e.key === 'Enter' && onEnter) {
            e.preventDefault()
            if (value.trim()) onEnter()
          } else if (e.key === 'Backspace' && value === '' && onEmpty) {
            e.preventDefault()
            onEmpty()
          }
        }}
      />
    </span>
  )
}

function AddButton({
  children,
  onClick,
}: {
  children: ReactNode
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-muted-foreground mt-1 -ml-2.5"
      onClick={onClick}
    >
      <PlusIcon aria-hidden="true" />
      {children}
    </Button>
  )
}
