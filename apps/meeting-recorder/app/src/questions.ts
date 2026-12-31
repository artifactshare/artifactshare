import type { Minutes, Question } from './api'
import { records } from './i18n/records.ts'

const replaceIn = (minutes: Minutes, change: (text: string) => string) => ({
  ...minutes,
  overview: change(minutes.overview),
  decisions: minutes.decisions.map((d) => ({ ...d, text: change(d.text) })),
  todos: minutes.todos.map((t) => ({ ...t, what: change(t.what) })),
  topics: minutes.topics.map((t) => ({
    ...t,
    title: change(t.title),
    points: t.points.map(change),
  })),
})

export const textsOf = (minutes: Minutes) => [
  minutes.overview,
  ...minutes.decisions.map((d) => d.text),
  ...minutes.todos.map((t) => t.what),
  ...minutes.topics.flatMap((t) => [t.title, ...t.points]),
]

// agent-allow(comment): "2 案" is not in "12 案", nor "May" in "Maybe"
const wordsOf = (words: string) => {
  const same = (end: string | undefined) =>
    [/\d/, /[A-Za-z]/].find((kind) => kind.test(end ?? ''))?.source
  const before = same(words.at(0))
  const after = same(words.at(-1))
  const literal = words.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
  return new RegExp(
    `${before ? `(?<!${before})` : ''}${literal}${after ? `(?!${after})` : ''}`,
    'g',
  )
}

export const isAbout = ({ todo, was }: Question, text: string) =>
  todo === null && text.search(wordsOf(was)) >= 0

const isOpen = (minutes: Minutes, question: Question) => {
  const { todo, was } = question
  return todo
    ? minutes.todos.some(
        (t) => t.key === todo.key && !t.done && t[todo.part] === was,
      )
    : textsOf(minutes).some((text) => isAbout(question, text))
}

export const openQuestions = (minutes: Minutes): Question[] =>
  minutes.questions.filter((question) => isOpen(minutes, question))

const putIn = (text: string, was: string, answer: string) =>
  text.replace(wordsOf(was), () => answer)

function put(
  minutes: Minutes,
  { todo, was }: Question,
  answer: string,
): Minutes {
  if (!todo) return replaceIn(minutes, (text) => putIn(text, was, answer))
  return {
    ...minutes,
    todos: minutes.todos.map((t) =>
      t.key === todo.key ? { ...t, [todo.part]: answer } : t,
    ),
  }
}

export function answered(
  minutes: Minutes,
  question: Question,
  answer: string,
): Minutes {
  const questions = minutes.questions.filter((other) => other !== question)
  return put({ ...minutes, questions }, question, answer)
}

export type Answer = { question: Question; answer: string; before: Minutes }

// agent-allow(comment): what the user changed since the answer stays as it is
export function takenBack(
  minutes: Minutes,
  { question, answer, before }: Answer,
): Minutes {
  const questions = [question, ...minutes.questions]
  const { todo, was } = question
  if (todo)
    return {
      ...minutes,
      questions,
      todos: minutes.todos.map((t) =>
        t.key === todo.key && t[todo.part] === answer
          ? { ...t, [todo.part]: was }
          : t,
      ),
    }
  const earlier = new Map(
    textsOf(before).map((text) => [putIn(text, was, answer), text]),
  )
  return replaceIn(
    { ...minutes, questions },
    (text) => earlier.get(text) ?? text,
  )
}

export function preview(
  minutes: Minutes,
  question: Question,
  answer: string,
): string | undefined {
  const text = textsOf(minutes).find((t) => isAbout(question, t))
  return text && putIn(text, question.was, answer)
}

// agent-allow(comment): readers of the shared minutes do not see the questions, so a guess has to be told from a fact
export const marked = (minutes: Minutes): Minutes =>
  openQuestions(minutes).reduce(
    (all, question) => put(all, question, records().unsure(question.was)),
    minutes,
  )
