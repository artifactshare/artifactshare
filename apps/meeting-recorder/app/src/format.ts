import type { Meeting, Minutes, Notes, Segment, Todo } from './api'
import { ALL_RECORDS, records } from './i18n/records.ts'

type Timed = Pick<Meeting, 'id' | 'seconds'>

const formats = new Map<string, Intl.DateTimeFormat>()

function dateIn(
  id: number,
  options: Intl.DateTimeFormatOptions,
  { locale } = records(),
): string {
  const key = locale + JSON.stringify(options)
  const format = formats.get(key) ?? new Intl.DateTimeFormat(locale, options)
  formats.set(key, format)
  return format.format(id)
}
const time = (id: number, words = records()) =>
  dateIn(id, { hour: 'numeric', minute: '2-digit' }, words)
const day = (id: number) => dateIn(id, records().day)
const year = (id: number, words = records()) =>
  dateIn(id, { ...words.day, year: 'numeric' }, words)
const weekday = (id: number) => dateIn(id, { weekday: 'short' })

const dateOf = (id: number, now: Date) =>
  new Date(id).getFullYear() === now.getFullYear() ? day(id) : year(id)

export const startedAt = (id: number, now = new Date()): string =>
  records().startedAt(dateOf(id, now), weekday(id), time(id))

export const clockRange = (start: number, end: number): string =>
  records().range(time(start), time(end))

export const dayName = (date: Date, now = new Date()): string =>
  records().dayName(dateOf(date.getTime(), now), weekday(date.getTime()))

export function dueChoices(
  now = new Date(),
): { day: 'today' | 'tomorrow' | 'monday'; value: string }[] {
  const inDays = (days: number) =>
    dayName(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + days),
      now,
    )
  return [
    { day: 'today', value: inDays(0) },
    { day: 'tomorrow', value: inDays(1) },
    { day: 'monday', value: inDays(7 - ((now.getDay() + 6) % 7)) },
  ]
}

export type Period = 'today' | 'thisWeek' | 'lastWeek' | 'earlier'

export function groups(
  meetings: Meeting[],
  now = new Date(),
): [Period, Meeting[]][] {
  const midnight = (daysAgo: number) =>
    new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - daysAgo,
    ).getTime()
  const monday = (now.getDay() + 6) % 7
  const starts: [Period, number][] = [
    ['today', midnight(0)],
    ['thisWeek', midnight(monday)],
    ['lastWeek', midnight(monday + 7)],
    ['earlier', -Infinity],
  ]
  const periodOf = ({ id }: Meeting) =>
    starts.find(([, start]) => id >= start)?.[0]
  return starts
    .map(([period]): [Period, Meeting[]] => [
      period,
      meetings.filter((meeting) => periodOf(meeting) === period),
    ])
    .filter(([, members]) => members.length > 0)
}

export function listFacts({ id, seconds }: Meeting, now = new Date()): string {
  const isToday = new Date(id).toDateString() === now.toDateString()
  const when = isToday ? time(id) : dateOf(id, now)
  return seconds === null ? when : records().facts(when, duration(seconds))
}

export function titleOf(meeting: Pick<Meeting, 'id' | 'title'>): string {
  return (
    meeting.title.trim() ||
    records().untitled(day(meeting.id), time(meeting.id))
  )
}

export function duration(seconds: number, words = records()): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return words.seconds(Math.floor(seconds))
  return minutes < 60
    ? words.minutes(minutes)
    : words.hours(Math.floor(minutes / 60), minutes % 60)
}

export function clock(seconds: number): string {
  const s = Math.floor(seconds)
  const pad = (n: number) => String(n).padStart(2, '0')
  const minutes = Math.floor(s / 60) % 60
  const hours = Math.floor(s / 3600)
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(s % 60)}`
    : `${pad(minutes)}:${pad(s % 60)}`
}

export const sinceText = (since: number, now = new Date()) =>
  records().since(dateOf(since, now))

export function voicesIn(segments: Segment[]): string[] {
  const voices = segments
    .filter((s) => s.source === 'system')
    .map((s) => s.speaker ?? 0)
  const count = Math.max(-1, ...voices) + 1
  return count < 2
    ? Array(count).fill(records().others)
    : Array.from({ length: count }, (_, i) => records().voice(i + 1))
}

export function namer(
  segments: Segment[],
  names: string[],
): (segment: Segment) => string {
  const { me, others } = records()
  const voices = voicesIn(segments).map((voice, i) => names[i]?.trim() || voice)
  return ({ source, speaker }) =>
    source === 'mic'
      ? me
      : (voices[speaker ?? (voices.length === 1 ? 0 : -1)] ?? others)
}

export function plainText(
  title: string,
  segments: Segment[],
  notes: Notes | undefined,
): string {
  const nameOf = namer(segments, notes?.speakers ?? [])
  const lines = segments.map((s) => `${clock(s.start)} ${nameOf(s)}: ${s.text}`)
  const parts = [title, lines.join('\n')]
  if (notes?.memo.trim()) parts.push(`${records().memo}\n${notes.memo.trim()}`)
  return parts.join('\n\n')
}

const numbered = (todos: Todo[]) =>
  todos
    .map((t, i) => `${i + 1}. ${records().carriedTodo(t.what, t.who, t.due)}`)
    .join('\n')

export function markdown(
  meeting: Timed,
  title: string,
  segments: Segment[],
  notes: Notes,
  carried: Todo[],
): string {
  const words = records()
  const nameOf = namer(segments, notes.speakers)
  const lines = segments.map(
    (s) => `**${clock(s.start)} ${nameOf(s)}** ${s.text}`,
  )
  return (
    [
      words.transcriptHead(
        title,
        whenOf(meeting),
        duration(meeting.seconds ?? 0),
        voicesIn(segments).length > 1,
      ),
      ...(notes.memo.trim()
        ? [`## ${words.memoOfRecorder}`, notes.memo.trim()]
        : []),
      ...(carried.length > 0 ? [`## ${words.carried}`, numbered(carried)] : []),
      `## ${words.transcript}`,
      ...lines,
    ].join('\n\n') + '\n'
  )
}

export const minutesRequest = (
  meeting: Timed,
  title: string,
  urls: { transcript: string; minutes: string },
  carried: Todo[],
): string =>
  records().minutesRequest(
    title,
    urls,
    pageHead(meeting, title).join('\n\n'),
    carried.length > 0,
  )

export const writingRequest = (transcript: string, carried: Todo[]): string =>
  records().writingRequest(transcript, carried.length > 0)

export function revisionRequest(
  transcript: string,
  { overview, decisions, todos, topics }: Minutes,
  words: string,
  last: { words: string; say: string } | undefined,
): string {
  const minutes = {
    overview,
    decisions,
    todos: todos.map(({ what, who, due, at, done }, i) => ({
      number: i + 1,
      what,
      who,
      due,
      at,
      done,
    })),
    topics,
  }
  return records().revisionRequest(
    transcript,
    JSON.stringify(minutes, null, 1),
    words,
    last,
  )
}

const CHECK = /\s*[（(]\s*(?:要確認|unconfirmed)\s*[）)]/g
export const needsCheck = (text: string) => text.search(CHECK) >= 0
export const confirmed = (text: string) => text.replace(CHECK, '')

const isNothing = (text: string) =>
  ALL_RECORDS.some(({ nothing }) => nothing === text)
export const isUnknown = (text: string) =>
  ALL_RECORDS.some(({ unknown }) => unknown === text)

export function tidied(minutes: Minutes): Minutes {
  const isWritten = (text: string) => text.trim() !== ''
  return {
    ...minutes,
    decisions: minutes.decisions.filter((d) => isWritten(d.text)),
    todos: minutes.todos.filter((t) => isWritten(t.what)),
    topics: minutes.topics
      .map((t) => ({
        ...t,
        title: isWritten(t.title) ? t.title : records().otherTopic,
        points: t.points.filter(isWritten),
      }))
      .filter(
        (t, i) =>
          t.points.length > 0 || isWritten(minutes.topics[i]?.title ?? ''),
      ),
  }
}

const whenOf = ({ id }: Timed, words = records()) =>
  `${year(id, words)} ${time(id, words)}`
const factsOf = (meeting: Timed, words = records()) =>
  words.facts(whenOf(meeting, words), duration(meeting.seconds ?? 0, words))
const pageHead = (meeting: Timed, title: string) => [
  `# ${title}`,
  factsOf(meeting),
]

export const pageOf = (meeting: Timed, title: string) =>
  [...pageHead(meeting, title), records().noMinutes].join('\n\n') + '\n'

export function minutesMarkdown(
  meeting: Timed,
  title: string,
  all: Minutes,
): string {
  const words = records()
  const minutes = tidied(all)
  const list = (lines: string[]) =>
    lines.length > 0
      ? lines.map((line) => `- ${line}`).join('\n')
      : words.nothing
  const row = (cells: string[]) =>
    `| ${cells.map((text) => text.replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ')} |`
  const tracked = minutes.todos.some((t) => t.done || t.since !== null)
  const columns = [...words.columns, ...(tracked ? [words.state] : [])]
  const todos = minutes.todos.map((t) => {
    const what =
      t.since === null ? t.what : words.sinceNote(t.what, sinceText(t.since))
    const state = t.done ? words.done : words.open
    return row([what, t.who, t.due, ...(tracked ? [state] : [])])
  })
  return (
    [
      ...pageHead(meeting, title),
      minutes.overview,
      `## ${words.decisions}`,
      list(minutes.decisions.map((d) => d.text)),
      `## ${words.todos}`,
      todos.length > 0
        ? [row(columns), row(columns.map(() => '---')), ...todos].join('\n')
        : words.nothing,
      `## ${words.topics}`,
      ...minutes.topics.flatMap((topic) => [
        `### ${topic.title}`,
        list(topic.points),
      ]),
    ].join('\n\n') + '\n'
  )
}

function timed(text: string): { text: string; at: string | null } {
  const [, before, at] =
    /^(.*?)\s*\[(\d+(?::\d\d){1,2})\]$/.exec(text.trim()) ?? []
  return at === undefined
    ? { text: text.trim(), at: null }
    : { text: before ?? '', at }
}

const itemsOf = (lines: string[]) =>
  lines
    .map((line) => /^\s*[-*]\s+(.+)$/.exec(line)?.[1]?.trim() ?? '')
    .filter((item) => item !== '' && !isNothing(item))

const rowsOf = (lines: string[]) =>
  lines
    .filter((line) => line.trim().startsWith('|'))
    .slice(2)
    .map((line) =>
      line
        .trim()
        .split(/(?<!\\)\|/)
        .slice(1)
        .map((cell) => cell.replaceAll('\\|', '|').trim()),
    )

function splitAt(
  mark: string,
  lines: string[],
): { before: string[]; parts: { name: string; lines: string[] }[] } {
  const before: string[] = []
  const parts: { name: string; lines: string[] }[] = []
  for (const line of lines) {
    if (line.startsWith(`${mark} `))
      parts.push({ name: line.slice(mark.length).trim(), lines: [] })
    else (parts.at(-1)?.lines ?? before).push(line)
  }
  return { before, parts }
}

export function minutesFrom(
  text: string,
  meeting: Timed,
  carried: Todo[],
): Minutes | undefined {
  const { before, parts } = splitAt('##', text.split(/\r?\n/))
  const words = ALL_RECORDS.find(({ decisions, todos, topics }) =>
    [decisions, todos, topics].every((name) =>
      parts.some((part) => part.name === name),
    ),
  )
  if (!words) return undefined
  const part = (name: string) => parts.find((p) => p.name === name)?.lines ?? []
  const facts = factsOf(meeting, words)
  const finished = new Set(itemsOf(part(words.finished)))
  const talks = splitAt('###', part(words.topics))
  const untitled = itemsOf(talks.before)
  return tidied({
    overview: before
      .map((line) => line.trim())
      .filter((line) => line !== '' && line !== facts && !line.startsWith('# '))
      .join('\n'),
    decisions: itemsOf(part(words.decisions)).map(timed),
    todos: [
      ...carried.map((t) => ({
        ...t,
        done: t.done || finished.has(t.what.trim()),
      })),
      ...rowsOf(part(words.todos)).map(([what = '', who, due]) => {
        const { text: task, at } = timed(what)
        return {
          what: isNothing(task) ? '' : task,
          who: who || words.unknown,
          due: due || words.unknown,
          at,
          key: '',
          done: false,
          done_in: null,
          since: null,
        }
      }),
    ],
    topics: [
      ...(untitled.length > 0
        ? [{ title: '', points: untitled, at: null }]
        : []),
      ...talks.parts.map(({ name, lines }) => {
        const { text: title, at } = timed(name)
        return { title, points: itemsOf(lines), at }
      }),
    ],
    questions: [],
    edited: false,
  })
}

export function secondsAt(text: string): number | undefined {
  if (!/^\d+(:\d\d){1,2}$/.test(text)) return undefined
  return text
    .split(':')
    .reduce((seconds, part) => seconds * 60 + Number(part), 0)
}

export const searchable = (text: string): string =>
  text.normalize('NFKC').toLowerCase().trim()
