import assert from 'node:assert/strict'
import test from 'node:test'
import {
  minutesFrom,
  minutesMarkdown,
  minutesRequest,
  pageOf,
  revisionRequest,
  writingRequest,
} from '../apps/meeting-recorder/app/src/format.ts'
import { setLanguage } from '../apps/meeting-recorder/app/src/i18n/language.ts'
import {
  answered,
  marked,
  openQuestions,
  takenBack,
} from '../apps/meeting-recorder/app/src/questions.ts'

const meeting = { id: new Date(2026, 11, 29, 21, 40).getTime(), seconds: 360 }
const urls = {
  transcript: 'https://as.test/a/t',
  minutes: 'https://as.test/a/m',
}
const todo = (what, more) => ({
  what,
  who: '佐藤',
  due: '未定',
  at: null,
  key: '',
  done: false,
  done_in: null,
  since: null,
  ...more,
})
const carried = [
  todo('文言を催促する', { since: meeting.id - 1 }),
  todo('一覧を作る', { since: meeting.id - 1 }),
]
const shapeIn = (request) =>
  request.slice(request.indexOf('# 定例'), request.indexOf('\n\n書き方:'))

test('an answer in the requested shape becomes minutes', () => {
  const answer = `# 定例

2026年12月29日 21:40、6 分

公開日を決めた。

## 決まったこと

- 公開は 1 月 29 日（要確認） [12:08]

## やること

| やること | 担当 | 期限 |
| --- | --- | --- |
| A \\| B を比べる [1:02:03] | 鈴木 | 1月4日 |
| 予約する |  | 未定 |

## 話したこと

### 公開 [00:04]

- 写真を大きくする

## 済んだやること

- 文言を催促する
`
  assert.deepEqual(minutesFrom(answer, meeting, carried), {
    overview: '公開日を決めた。',
    decisions: [{ text: '公開は 1 月 29 日（要確認）', at: '12:08' }],
    todos: [
      { ...carried[0], done: true },
      carried[1],
      todo('A | B を比べる', { who: '鈴木', due: '1月4日', at: '1:02:03' }),
      todo('予約する', { who: '未定' }),
    ],
    topics: [{ title: '公開', points: ['写真を大きくする'], at: '00:04' }],
    questions: [],
    edited: false,
  })
})

test('the shape in the request is one that the app reads', () => {
  const request = minutesRequest(meeting, '定例', urls, carried)
  assert.ok(request.includes(urls.transcript) && request.includes(urls.minutes))
  const minutes = minutesFrom(shapeIn(request), meeting, [])
  assert.deepEqual(minutes.decisions, [{ text: '決まったこと', at: '00:00' }])
  assert.deepEqual(minutes.topics, [
    { title: '話題', points: ['話したこと'], at: '00:00' },
  ])
  assert.equal(minutes.todos[0].what, 'やること')
})

test('minutes without a decision or a to-do are read as empty', () => {
  const empty = {
    overview: '雑談だった。',
    decisions: [],
    todos: [],
    topics: [{ title: '車', points: ['視点の高さ'], at: null }],
    questions: [],
    edited: false,
  }
  const page = minutesMarkdown(meeting, '定例', empty)
  assert.deepEqual(minutesFrom(page, meeting, []), empty)
})

test('a page in another shape is not taken for minutes', () => {
  for (const page of [
    pageOf(meeting, '定例'),
    '<!doctype html><h2>やること</h2>',
  ])
    assert.equal(minutesFrom(page, meeting, []), undefined)
})

const asked = () => ({
  overview: '公開は 29 日。',
  decisions: [{ text: '29 日に公開する', at: null }],
  todos: [todo('送る', { key: 'a', due: '金曜' })],
  topics: [],
  questions: [
    {
      ask: '公開は 29 日ですか',
      at: null,
      was: '29 日',
      todo: null,
      answers: ['20 日'],
    },
    {
      ask: 'いつ送りますか',
      at: null,
      was: '金曜',
      todo: { key: 'a', part: 'due' },
      answers: ['月曜'],
    },
  ],
  edited: false,
})

test('an answer changes every place that it is about and settles the question', () => {
  const minutes = asked()
  const [day, due] = minutes.questions
  const next = answered(answered(minutes, day, '$& 日'), due, '月曜')
  assert.equal(next.overview, '公開は $& 日。')
  assert.equal(next.decisions[0].text, '$& 日に公開する')
  assert.equal(next.todos[0].due, '月曜')
  assert.deepEqual(next.questions, [])
})

test('a number is not found inside a longer one', () => {
  const minutes = asked()
  const overview = '129 日後、29 日に。'
  const [day] = minutes.questions
  const next = answered({ ...minutes, overview }, day, '20 日')
  assert.equal(next.overview, '129 日後、20 日に。')
})

test('an answer is taken back without what the user changed since', () => {
  const before = asked()
  const [question, due] = before.questions
  const next = answered(before, question, '20 日')
  const edited = { ...next, overview: '書き直した。' }
  const back = takenBack(edited, { question, answer: '20 日', before })
  assert.equal(back.overview, '書き直した。')
  assert.equal(back.decisions[0].text, '29 日に公開する')
  assert.deepEqual(back.questions, [question, due])
})

test('a question is over once the user changed or finished what it asks about', () => {
  const minutes = asked()
  const [day, due] = minutes.questions
  const settled = (more) =>
    openQuestions({ ...minutes, todos: [{ ...minutes.todos[0], ...more }] })
  assert.deepEqual(settled({}), [day, due])
  assert.deepEqual(settled({ due: '月曜' }), [day])
  assert.deepEqual(settled({ done: true }), [day])
  assert.deepEqual(openQuestions({ ...minutes, overview: '', decisions: [] }), [
    due,
  ])
})

test('shared minutes tell what nobody has confirmed', () => {
  const page = minutesMarkdown(meeting, '定例', marked(asked()))
  assert.ok(page.includes('公開は 29 日（要確認）。'))
  assert.ok(page.includes('| 送る | 佐藤 | 金曜（要確認） |'))
})

test('a request in words carries the minutes with numbers and the talk before', () => {
  const minutes = asked()
  const request = revisionRequest('# 文字起こし', minutes, '短くして', {
    words: '前の頼み',
    say: '前の返事',
  })
  assert.ok(request.includes('## 本人の頼み\n\n短くして'))
  assert.ok(request.includes('本人: 前の頼み\nあなた: 前の返事'))
  assert.ok(request.includes('"number": 1'))
  assert.ok(!request.includes('"questions"'))
})

const inEnglish = (run) => {
  setLanguage('en')
  try {
    run()
  } finally {
    setLanguage('ja')
  }
}

test('the shape in the English request is one that the app reads', () =>
  inEnglish(() => {
    const request = minutesRequest(meeting, 'Weekly', urls, carried)
    const shape = request.slice(
      request.indexOf('# Weekly'),
      request.indexOf('\n\nHow to write:'),
    )
    const minutes = minutesFrom(shape, meeting, [])
    assert.deepEqual(minutes.decisions, [{ text: 'Decision', at: '00:00' }])
    assert.deepEqual(minutes.topics, [
      { title: 'Topic', points: ['Point'], at: '00:00' },
    ])
    assert.equal(minutes.todos[0].what, 'To-do')
    assert.doesNotMatch(
      minutesRequest(meeting, 'Weekly', urls, []) +
        writingRequest('', [todo('x', { who: 'A', due: 'B' })]) +
        revisionRequest(
          '',
          { ...asked(), decisions: [], todos: [], overview: '', topics: [] },
          '',
          undefined,
        ),
      /[ぁ-んァ-ヶ一-龠]/,
    )
  }))

test('minutes written in one language are read after a change to the other', () => {
  const minutes = {
    overview: '雑談だった。',
    decisions: [],
    todos: [todo('送る')],
    topics: [{ title: '車', points: ['視点の高さ'], at: null }],
    questions: [],
    edited: false,
  }
  const page = minutesMarkdown(meeting, '定例', minutes)
  inEnglish(() => assert.deepEqual(minutesFrom(page, meeting, []), minutes))
})

test('a word is not found inside a longer one', () => {
  const minutes = { ...asked(), overview: 'Maybe on May 3.' }
  const question = { ...minutes.questions[0], was: 'May' }
  assert.equal(answered(minutes, question, 'June').overview, 'Maybe on June 3.')
})
