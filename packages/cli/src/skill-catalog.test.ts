import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { writeSuccess } from './output.js'
import {
  collectBody,
  expectFailure,
  expectSuccess,
  runAsync,
  withServer,
} from './test/helpers.js'

const ENTRY = {
  id: 'skl1234567',
  name: 'weekly-report',
  title: 'Weekly report',
  description: 'Writes the weekly report.',
  url: 'https://artifactshare.test/a/skl1234567',
  version: 3,
  updated_at: '2026-12-01T00:00:00.000Z',
  audience: { kind: 'project', project: { id: 'prj1', name: 'Reports' } },
  defaults: [
    { kind: 'user' },
    { kind: 'project', project: { id: 'prj1', name: 'Reports' } },
  ],
  made_count: 4,
  has_scripts: true,
  mine: false,
}
const CHAIN = {
  user: { id: 'skl1234567', name: 'weekly-report', title: 'Weekly report' },
  workspace: null,
  effective: 'user',
}
const LIST = { skills: [ENTRY], default_chain: CHAIN }
const SHOW = {
  skill: ENTRY,
  default_chain: CHAIN,
  asks: [
    {
      prompt: 'Use the Weekly report skill to make <what you need> as HTML',
      when: 'Anywhere.',
    },
  ],
  made: [
    {
      id: 'art1234567',
      title: 'Week 48',
      url: 'https://artifactshare.test/a/art1234567',
      made_at: '2026-12-02T00:00:00.000Z',
      made_by: 'Sato',
      skill_version: 2,
    },
  ],
}

let configHome: string

beforeEach(async () => {
  configHome = await mkdtemp(join(tmpdir(), 'artifactshare-cli-skill-catalog-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(configHome, { recursive: true, force: true })
})

const env = () => ({
  ARTIFACTSHARE_TOKEN: 'test-token',
  ARTIFACTSHARE_CONFIG_HOME: configHome,
})

function catalogServer(served: string[]) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    served.push(`${request.method} ${request.url}`)
    await collectBody(request)
    const json = (status: number, body: unknown) => {
      response.statusCode = status
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(body))
    }
    if (request.url === '/api/cli/skills') return json(200, LIST)
    if (request.url === '/api/cli/skills/skl1234567/details')
      return json(200, SHOW)
    return json(404, { error: { code: 'not-found', message: 'Not found.' } })
  }
}

test('skill list returns every skill with who can use it, its defaults, and the fallback default', async () => {
  const served: string[] = []
  await withServer(catalogServer(served), async (baseUrl) => {
    const result = await runAsync(
      ['skill', 'list', '--base-url', baseUrl, '--json'],
      env(),
    )
    assert.deepEqual(expectSuccess(result, 'skill list').data, LIST)
  })
  assert.deepEqual(served, ['GET /api/cli/skills'])
})

test('skill show reads one skill by ID or URL and refuses anything else', async () => {
  const served: string[] = []
  await withServer(catalogServer(served), async (baseUrl) => {
    const byUrl = await runAsync(
      [
        'skill',
        'show',
        'https://artifactshare.test/a/skl1234567',
        '--base-url',
        baseUrl,
        '--json',
      ],
      env(),
    )
    assert.deepEqual(expectSuccess(byUrl, 'skill show').data, SHOW)
    expectFailure(
      await runAsync(['skill', 'show', '--base-url', baseUrl, '--json'], env()),
      { command: 'skill show', code: 'validation_failed' },
    )
    expectFailure(
      await runAsync(
        ['skill', 'show', 'sk0000000x', '--base-url', baseUrl, '--json'],
        env(),
      ),
      { command: 'skill show', code: 'target_not_found' },
    )
  })
  assert.deepEqual(served, [
    'GET /api/cli/skills/skl1234567/details',
    'GET /api/cli/skills/sk0000000x/details',
  ])
})

test('skill list for people prints a table and ends with the skill the AI uses without a project default', () => {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  writeSuccess('skill list', LIST, { json: false })
  const output = String(write.mock.calls[0]![0])
  expect(output).toContain('Who can use it')
  expect(output).toMatch(
    /Weekly report \(scripts\)\s+Members of "Reports"\s+Your default, Default of "Reports"\s+4\s+skl1234567/u,
  )
  expect(output.trimEnd().split('\n').at(-1)).toBe(
    'If the project you post to has no default, your AI uses "Weekly report" (your default).',
  )

  writeSuccess(
    'skill list',
    {
      skills: [],
      default_chain: { user: null, workspace: null, effective: null },
    },
    { json: false },
  )
  expect(String(write.mock.calls[1]![0])).toBe(
    'No skills yet. Publish one with skill publish <folder>.\n\nIf the project you post to has no default, your AI uses no skill.\n',
  )
})

test('skill show for people prints what to tell the AI and the files made with it', () => {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  writeSuccess('skill show', SHOW, { json: false })
  const output = String(write.mock.calls[0]![0])
  expect(output).toContain(
    '"Use the Weekly report skill to make <what you need> as HTML"',
  )
  expect(output).toContain('Who can use it: Members of "Reports"')
  expect(output).toContain(
    'Week 48 (v2, Sato, 2026-12-02) https://artifactshare.test/a/art1234567',
  )
})
