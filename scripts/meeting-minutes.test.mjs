import assert from 'node:assert/strict'
import test from 'node:test'
import {
  minutesFrom,
  minutesMarkdown,
  minutesRequest,
  pageOf,
} from '../apps/meeting-recorder/app/src/format.ts'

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
