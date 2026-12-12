import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'vitest'
import { expectFailure, expectSuccess, runAsync } from './test/helpers.js'

let cwd: string

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'artifactshare-cli-skill-init-'))
})

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true })
})

const offline = () => ({
  ARTIFACTSHARE_CONFIG_HOME: join(cwd, 'no-config'),
  ARTIFACTSHARE_BASE_URL: 'http://127.0.0.1:9',
})

test('skill init writes a SKILL.md to fill in and a references folder, without signing in', async () => {
  const result = await runAsync(
    ['skill', 'init', 'weekly-report', '--json'],
    offline(),
    { cwd },
  )
  const folder = join(cwd, 'weekly-report')
  assert.deepEqual(expectSuccess(result, 'skill init').data, {
    name: 'weekly-report',
    path: folder,
    files: ['SKILL.md', 'references/example.md'],
    next_command: `npx --yes @artifactshare/cli skill publish ${folder}`,
  })
  const skillMd = await readFile(join(folder, 'SKILL.md'), 'utf8')
  assert.match(skillMd, /^---\nname: weekly-report\ndescription: .+\n---\n/u)
  assert.match(skillMd, /^## Rules$/mu)
  assert.match(skillMd, /^## What to change$/mu)
  assert.deepEqual(await readdir(join(folder, 'references')), ['example.md'])
})

test('skill init --dir creates the folder inside that folder, and an empty folder is reused', async () => {
  await mkdir(join(cwd, 'skills', 'notes'), { recursive: true })
  const result = await runAsync(
    ['skill', 'init', 'notes', '--dir', 'skills', '--json'],
    offline(),
    { cwd },
  )
  assert.equal(
    expectSuccess(result, 'skill init').data.path,
    join(cwd, 'skills', 'notes'),
  )
  assert.deepEqual((await readdir(join(cwd, 'skills', 'notes'))).sort(), [
    'SKILL.md',
    'references',
  ])
})

test('skill init refuses a folder that already has files and leaves it as it was', async () => {
  const folder = join(cwd, 'notes')
  await mkdir(folder)
  await writeFile(join(folder, 'SKILL.md'), 'mine\n')
  const failure = expectFailure(
    await runAsync(['skill', 'init', 'notes', '--json'], offline(), { cwd }),
    { command: 'skill init', code: 'output_exists' },
  )
  assert.deepEqual(failure.error.details, { path: folder })
  assert.equal(await readFile(join(folder, 'SKILL.md'), 'utf8'), 'mine\n')
  assert.deepEqual(await readdir(folder), ['SKILL.md'])
})

test('skill init refuses a name a skill cannot have', async () => {
  for (const args of [
    ['skill', 'init', '--json'],
    ['skill', 'init', 'Weekly_Report', '--json'],
    ['skill', 'init', 'a'.repeat(65), '--json'],
  ])
    expectFailure(await runAsync(args, offline(), { cwd }), {
      command: 'skill init',
      code: 'validation_failed',
    })
  assert.deepEqual(await readdir(cwd), [])
})
