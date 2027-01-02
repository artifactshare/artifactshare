import { parquetReadObjects } from 'hyparquet'
import { beforeEach, describe, expect, test } from 'vitest'
import { accessLogOnMemory } from '~/test/access-log-namespace'
import { fileAccessReader } from './access-log-search'
import type { FileAccess } from './access-log-store'

const NOW = Date.parse('2026-12-31T12:00:00.000Z')
const MINUTE = 60_000
const DAY = 86_400_000
const PREFIX = 'access-log/ws/'
const MATE: FileAccess['actor'] = {
  id: 'mate',
  email: 'Mate@example.com',
  name: 'Mate',
  kind: 'human',
}

let log: ReturnType<typeof accessLogOnMemory>

beforeEach(() => {
  log = accessLogOnMemory()
})

function record(overrides: Partial<FileAccess> = {}) {
  return log.store.record({
    type: 'artifact.view',
    at: NOW,
    file: { id: 'file1', name: 'Plan' },
    actor: MATE,
    via: 'web',
    clientName: null,
    ...overrides,
  })
}

type Filter = Parameters<typeof fileAccessReader>[2]
type Page = Parameters<ReturnType<typeof fileAccessReader>>[0]

const reader = (filter: Partial<Filter> = {}) =>
  fileAccessReader(
    { plan: (search) => Promise.resolve(log.store.plan(search)) },
    log.bucket,
    { from: null, until: null, person: '', file: null, type: null, ...filter },
  )

const search = (filter: Partial<Filter> = {}, page: Partial<Page> = {}) =>
  reader(filter)({ before: null, limit: 50, ...page })

const keys = async () =>
  (await log.bucket.list({ prefix: PREFIX })).objects.map(({ key }) => key)

async function sealAll(now: number): Promise<void> {
  const next = await log.store.seal(PREFIX, now)
  if (next !== null && next <= now) await sealAll(now)
}

const sealEverything = () => sealAll(NOW + 60 * DAY)

test.each(['open', 'sealed'])(
  'a row keeps who, what, and how while it is %s',
  async (state) => {
    record({ via: 'mcp', clientName: 'Assistant', type: 'artifact.download' })
    if (state === 'sealed') await sealEverything()
    expect(await search()).toEqual([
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
  },
)

test('a sealed file stands on its own', async () => {
  record({ actor: null })
  await sealEverything()
  const [key] = await keys()
  expect(key).toBe(`access-log/ws/2026-12/${NOW}-1.parquet`)
  const file = await (await log.bucket.get(key!))!.arrayBuffer()
  expect(await parquetReadObjects({ file })).toEqual([
    {
      id: BigInt(NOW) * 1_000n,
      occurred_at: new Date(NOW),
      download: false,
      via: 'web',
      client: null,
      file_id: 'file1',
      file_name: 'Plan',
      actor_id: null,
      actor_email: null,
      actor_name: null,
      actor_kind: null,
    },
  ])
})

describe('repeats', () => {
  test('the same access within a minute is one row, across a month end too', async () => {
    const newYear = Date.parse('2027-01-01T00:00:00.000Z')
    record({ at: newYear - 30_000 })
    await log.store.seal(PREFIX, newYear + 1_000)
    record({ at: newYear + 10_000 })
    expect(await search()).toHaveLength(1)
    record({ at: newYear + 31_000 })
    expect(await search()).toHaveLength(2)
  })

  test('another channel, kind, or person is another row', async () => {
    record()
    record({ via: 'cli' })
    record({ type: 'artifact.download' })
    record({ actor: { ...MATE!, id: 'owner', email: 'owner@example.com' } })
    expect(await search()).toHaveLength(4)
  })

  test('visitors without an account are never merged, and never share an id', async () => {
    log = accessLogOnMemory(undefined, 2)
    for (let visitor = 0; visitor < 5; visitor++) record({ actor: null })
    expect((await search()).map(({ id }) => id)).toEqual(
      [4, 3, 2, 1, 0].map((nth) => `!${NOW}00${nth}`),
    )
  })
})

describe.each(['open', 'sealed'])('searching %s rows', (state) => {
  beforeEach(async () => {
    record({ at: NOW - 40 * DAY, file: { id: 'file1', name: 'Old plan' } })
    record({ at: NOW - DAY, type: 'artifact.download' })
    record({ at: NOW - 5 * MINUTE, file: { id: 'file2', name: 'Budget' } })
    record({ at: NOW, actor: null })
    if (state === 'sealed') await sealEverything()
  })

  test('continues after a row of the other store at the same moment', async () => {
    const createdAt = new Date(NOW).toISOString()
    expect(await search({}, { before: { createdAt, id: 'abc' } })).toHaveLength(
      4,
    )
  })

  test.each([
    ['the name it had then', { file: { ids: [], name: 'OLD' } }, 1],
    ['a file by id', { file: { ids: ['file1'], name: 'old' } }, 3],
    ['a file nobody opened', { file: { ids: ['none'], name: '' } }, 0],
    ['a person', { person: 'mate@example.com' }, 3],
    ['a stranger', { person: 'guest@other.example' }, 0],
    [
      'a person and a file',
      { person: 'mate@example.com', file: { ids: ['file1'], name: '' } },
      2,
    ],
    ['downloads', { type: 'artifact.download' }, 1],
    ['views', { type: 'artifact.view' }, 3],
    ['a period', { from: NOW - 2 * DAY, until: NOW - MINUTE }, 2],
    ['the first moment of a period', { from: NOW }, 1],
  ] satisfies Array<[string, Partial<Filter>, number]>)(
    '%s',
    async (_, filter, count) => {
      expect(await search(filter)).toHaveLength(count)
    },
  )
})

test('a search reads only the files that can hold what it looks for', async () => {
  record({ at: NOW - 40 * DAY, file: { id: 'file2', name: 'Budget' } })
  record()
  await sealEverything()
  const read: string[] = []
  const get = log.bucket.get.bind(log.bucket)
  log.bucket.get = ((key: string) => {
    read.push(key)
    return get(key)
  }) as typeof get
  await search({ file: { ids: ['file2'], name: '' } })
  expect(read).toEqual([expect.stringContaining('/2026-11/')])
  await search({ person: 'guest@other.example' })
  await search({}, { limit: 1 })
  expect(read).toHaveLength(3)
})

function seededRandom(seed: number) {
  let state = seed
  return () => {
    state = (state * 48_271) % 2_147_483_647
    return state / 2_147_483_647
  }
}

test('a crash at any step loses and repeats nothing, for any search and page size', async () => {
  const random = seededRandom(7)
  const pick = (count: number) => Math.floor(random() * count)
  log = accessLogOnMemory(undefined, 40)
  const all: Array<{
    id: string
    person: string
    file: string
    down: boolean
  }> = []
  const steps = ['put', 'commit'] as const
  let crashed = 0

  let at = NOW - 90 * DAY
  for (let round = 0; round < 12; round++) {
    for (let i = 0; i < 60; i++) {
      at += MINUTE + pick(4 * 60) * MINUTE
      const person = `user${pick(4)}`
      const file = `file${pick(6)}`
      const down = pick(4) === 0
      record({
        at,
        type: down ? 'artifact.download' : 'artifact.view',
        file: { id: file, name: `Report ${file}` },
        actor: { ...MATE!, id: person, email: `${person}@example.com` },
      })
      all.unshift({ id: `!${at}000`, person, file, down })
    }
    const step = steps[pick(2)]!
    const { bucket } = log
    const put = bucket.put.bind(bucket)
    bucket.put = (async (...args: Parameters<typeof put>) => {
      if (step === 'put') throw new Error('crash')
      await put(...args)
      throw new Error('crash')
    }) as typeof bucket.put
    at += 3 * MINUTE
    await log.store.seal(PREFIX, at).catch(() => crashed++)
    bucket.put = put as typeof bucket.put
    if (pick(2)) await sealAll(at)

    for (let i = 0; i < 12; i++) {
      const person = pick(2) ? `user${pick(5)}` : ''
      const file = pick(2) ? `file${pick(7)}` : ''
      const type = pick(3) ? null : ('artifact.download' as const)
      const read = reader({
        person: person && `${person}@example.com`,
        file: file ? { ids: pick(2) ? [file] : [], name: file } : null,
        type,
      })
      const limit = 1 + pick(90)
      const found: string[] = []
      for (let before: Page['before'] = null; ;) {
        const rows = await read({ before, limit })
        found.push(...rows.map(({ id }) => id))
        const last = rows.at(-1)
        if (rows.length < limit || !last) break
        before = { createdAt: last.created_at, id: last.id }
      }
      expect(found).toEqual(
        all
          .filter(
            (row) =>
              (!person || row.person === person) &&
              (!file || row.file === file) &&
              (!type || row.down),
          )
          .map(({ id }) => id),
      )
    }
  }
  expect(crashed).toBe(12)
})

test('a full table waits until no repeat of its rows can come', async () => {
  log = accessLogOnMemory(undefined, 1)
  record()
  expect(await log.store.seal(PREFIX, NOW + 1_000)).toBe(NOW + 2 * MINUTE)
  record({ at: NOW + 3_000 })
  expect(await search()).toHaveLength(1)
})

test('a table of very long names is full before its row limit', () => {
  const file = { id: 'file1', name: 'x'.repeat(15_999_999) }
  expect(record({ file, actor: null })).toEqual({ filledTable: false })
  expect(record({ actor: null })).toEqual({ filledTable: true })
})

test('a crash while a month expires leaves a working search, and the next run deletes the file', async () => {
  record({ at: NOW - 400 * DAY })
  await sealEverything()
  record()
  const remove = log.bucket.delete.bind(log.bucket)
  log.bucket.delete = () => Promise.reject(new Error('crash'))
  await expect(log.store.expire(NOW + DAY)).rejects.toThrow('crash')
  expect(await search()).toHaveLength(1)
  log.bucket.delete = remove
  await log.store.expire(NOW + DAY)
  expect(await keys()).toEqual([])
})

test('a month is kept for a year after it ends, sealed or not', async () => {
  record({ at: Date.parse('2025-11-30T00:00:00.000Z'), actor: null })
  await sealEverything()
  record({ at: Date.parse('2025-11-30T01:00:00.000Z') })
  record({ at: Date.parse('2025-12-31T00:00:00.000Z') })
  await log.store.expire(Date.parse('2026-12-01T00:00:00.000Z'))
  expect(await search()).toHaveLength(3)
  await log.store.expire(Date.parse('2026-12-02T00:00:00.000Z'))
  expect(await search()).toHaveLength(1)
  expect(await keys()).toEqual([])
  expect(log.database.prepare('SELECT * FROM segment_values').all()).toEqual([])
})

test('the rows of this month are counted in both places', async () => {
  log = accessLogOnMemory(undefined, 2)
  record({ at: NOW - 40 * DAY })
  expect(record({ at: NOW - 3 * MINUTE })).toEqual({ filledTable: false })
  expect(record({ at: NOW - 2 * MINUTE })).toEqual({ filledTable: true })
  await sealAll(NOW)
  expect(await keys()).toHaveLength(2)
  record()
  expect(log.store.recordedInMonthOf(NOW)).toBe(3)
})
