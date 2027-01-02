import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test } from 'vitest'
import {
  AccessLogStore,
  type FileAccess,
  type FileAccessSearch,
  type SqlRunner,
} from './access-log-store'

const NOW = Date.parse('2026-12-31T12:00:00.000Z')
const MINUTE = 60_000
const DAY = 86_400_000
const MATE: FileAccess['actor'] = {
  id: 'mate',
  email: 'Mate@example.com',
  name: 'Mate',
  kind: 'human',
}

let database: DatabaseSync
let store: AccessLogStore

beforeEach(() => {
  database = new DatabaseSync(':memory:')
  const run: SqlRunner = (query, ...values) =>
    database.prepare(query).all(...values) as never
  store = new AccessLogStore(run)
})

function record(overrides: Partial<FileAccess> = {}) {
  store.record({
    type: 'artifact.view',
    at: NOW,
    file: { id: 'file1', name: 'Plan' },
    actor: MATE,
    via: 'web',
    clientName: null,
    ...overrides,
  })
}

function search(overrides: Partial<FileAccessSearch> = {}) {
  return store.search({
    from: null,
    until: null,
    before: null,
    person: '',
    file: null,
    type: null,
    limit: 50,
    ...overrides,
  })
}

const times = (rows: ReturnType<typeof search>) =>
  rows.map((row) => row.created_at)

test('a row keeps who, what, and how', () => {
  record({ via: 'mcp', clientName: 'Assistant', type: 'artifact.download' })
  expect(search()).toEqual([
    {
      id: `!${NOW}000`,
      type: 'artifact.download',
      created_at: '2026-12-31T12:00:00.000Z',
      via: 'mcp',
      client_name: 'Assistant',
      actor_user_id: 'mate',
      actor_email: 'mate@example.com',
      actor_name: 'Mate',
      actor_kind: 'human',
      target_id: 'file1',
      subject_name: 'Plan',
    },
  ])
})

describe('repeats', () => {
  test('the same access within a minute is one row, across a month end too', () => {
    const newYear = Date.parse('2027-01-01T00:00:00.000Z')
    record({ at: newYear - 30_000 })
    record({ at: newYear + 10_000 })
    expect(search()).toHaveLength(1)
    record({ at: newYear + 31_000 })
    expect(search()).toHaveLength(2)
  })

  test('another channel, kind, or person is another row', () => {
    record()
    record({ via: 'cli' })
    record({ type: 'artifact.download' })
    record({ actor: { ...MATE!, id: 'owner', email: 'owner@example.com' } })
    expect(search()).toHaveLength(4)
  })

  test('visitors without an account are never merged', () => {
    record({ actor: null })
    record({ actor: null })
    expect(search()).toMatchObject([
      { id: `!${NOW}001`, actor_email: null },
      { id: `!${NOW}000`, actor_email: null },
    ])
  })
})

describe('search', () => {
  beforeEach(() => {
    record({ at: NOW - 40 * DAY, file: { id: 'file1', name: 'Old plan' } })
    record({ at: NOW - DAY, type: 'artifact.download' })
    record({ at: NOW - 5 * MINUTE, file: { id: 'file2', name: 'Budget' } })
    record({ at: NOW, actor: null })
  })

  test('pages newest first through the months', () => {
    const first = search({ limit: 2 })
    const last = first.at(-1)!
    const rest = search({ before: { createdAt: last.created_at, id: last.id } })
    expect(times([...first, ...rest])).toEqual([
      '2026-12-31T12:00:00.000Z',
      '2026-12-31T11:55:00.000Z',
      '2026-12-30T12:00:00.000Z',
      '2026-11-21T12:00:00.000Z',
    ])
  })

  test('continues after a row of the other store at the same moment', () => {
    const createdAt = new Date(NOW).toISOString()
    expect(search({ before: { createdAt, id: 'abc' } })).toHaveLength(4)
  })

  test.each([
    [
      'a former name finds every access to the file',
      { file: { ids: [], name: 'old' } },
      3,
    ],
    [
      'files the database matched',
      { file: { ids: ['file2'], name: 'zzz' } },
      1,
    ],
    ['a file nobody opened', { file: { ids: ['none'], name: '' } }, 0],
    ['a person', { person: 'mate@example.com' }, 3],
    ['a stranger', { person: 'guest@other.example' }, 0],
    [
      'a person and a file',
      { person: 'mate@example.com', file: { ids: ['file1'], name: '' } },
      2,
    ],
    ['downloads', { type: 'artifact.download' }, 1],
    ['a period', { from: NOW - 2 * DAY, until: NOW - MINUTE }, 2],
  ] satisfies Array<[string, Partial<FileAccessSearch>, number]>)(
    '%s',
    (_, filters, count) => {
      expect(search(filters)).toHaveLength(count)
    },
  )
})

test('a month is kept for a year after it ends, then goes with names nobody else has', () => {
  record({
    at: Date.parse('2025-11-30T00:00:00.000Z'),
    file: { id: 'old', name: 'Old' },
    actor: null,
  })
  record({ at: Date.parse('2025-12-31T00:00:00.000Z') })
  store.prune(Date.parse('2026-12-01T00:00:00.000Z'))
  expect(search()).toHaveLength(2)
  store.prune(Date.parse('2026-12-02T00:00:00.000Z'))
  expect(search()).toMatchObject([{ target_id: 'file1' }])
  expect(database.prepare('SELECT shareable_id FROM files').all()).toEqual([
    { shareable_id: 'file1' },
  ])
  store.prune(Date.parse('2028-01-01T00:00:00.000Z'))
  expect(database.prepare('SELECT * FROM people').all()).toEqual([])
})
