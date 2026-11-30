import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readJsonRecord, withFileLock, writeJsonAtomic } from './json-file.js'
import { loadGlobalConfig, updateGlobalConfig } from './token-store.js'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'artifactshare-json-file-'))
  process.env.ARTIFACTSHARE_CONFIG_HOME = directory
})

afterEach(async () => {
  delete process.env.ARTIFACTSHARE_CONFIG_HOME
  await rm(directory, { recursive: true, force: true })
})

test('locked read-modify-write keeps every concurrent update', async () => {
  const path = join(directory, 'counter.json')
  await writeJsonAtomic(path, { count: 0 })
  await Promise.all(
    Array.from({ length: 25 }, () =>
      withFileLock(path, async () => {
        const read = await readJsonRecord(path)
        const count = read.kind === 'ok' ? Number(read.value.count) : 0
        await writeJsonAtomic(path, { count: count + 1 })
      }),
    ),
  )
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ count: 25 })
  expect(await readdir(directory)).toEqual(['counter.json'])
})

test('a lock left by a crashed process is taken over once it is stale', async () => {
  const path = join(directory, 'state.json')
  await writeFile(`${path}.lock`, '')
  const old = new Date(Date.now() - 60_000)
  await utimes(`${path}.lock`, old, old)
  expect(await withFileLock(path, async () => 'ran')).toBe('ran')
  expect(await readdir(directory)).toEqual([])
})

test.each([
  ['', 'corrupt'],
  ['{"profiles":', 'corrupt'],
  ['[]', 'corrupt'],
  ['{"profiles":[]}', 'corrupt'],
  ['{"profiles":{"bad":null}}', 'ok'],
  ['{"default_profile":3}', 'corrupt'],
  ['{"default_profile":"a","profiles":{"a":{}}}', 'ok'],
])('config.json %j reads as %s', async (text, kind) => {
  await writeFile(join(directory, 'config.json'), text)
  expect((await loadGlobalConfig()).kind).toBe(kind)
})

test('a corrupt config.json is never overwritten', async () => {
  const path = join(directory, 'config.json')
  await writeFile(path, '{"profiles":')
  const written = await updateGlobalConfig(() => ({ default_profile: 'a' }))
  expect(written).toEqual({ ok: false, reason: 'config_corrupt', path })
  expect(await readFile(path, 'utf8')).toBe('{"profiles":')
})

test('concurrent profile writes all survive', async () => {
  await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      updateGlobalConfig((config) => ({
        ...config,
        profiles: { ...config.profiles, [`p${index}`]: { email: null } },
      })),
    ),
  )
  const loaded = await loadGlobalConfig()
  expect(
    loaded.kind === 'ok' && Object.keys(loaded.config.profiles ?? {}).sort(),
  ).toEqual(Array.from({ length: 12 }, (_, index) => `p${index}`).sort())
})
