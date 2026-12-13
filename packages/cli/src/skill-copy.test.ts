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

const COPIED = {
  id: 'cpy1234567',
  name: 'weekly-report',
  url: 'https://artifactshare.test/a/cpy1234567',
  visibility: 'private',
  version_id: 'ver1',
  version_number: 1,
  folder_sha256: 'b'.repeat(64),
  created: true,
  copied_from: { id: 'skl1234567', name: 'weekly-report', version_number: 4 },
}
const PROJECTS = {
  projects: [
    {
      id: 'prj1',
      name: 'Team skills',
      description: null,
      base_visibility: 'workspace',
      file_count: 3,
      updated_at: '2026-06-09T00:00:00.000Z',
    },
  ],
}

let configHome: string

beforeEach(async () => {
  configHome = await mkdtemp(join(tmpdir(), 'artifactshare-cli-copy-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(configHome, { recursive: true, force: true })
})

const env = () => ({
  ARTIFACTSHARE_TOKEN: 'test-token',
  ARTIFACTSHARE_CONFIG_HOME: configHome,
})

function copyServer(served: string[]) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const body = await collectBody(request)
    served.push(`${request.method} ${request.url} ${body}`.trimEnd())
    const json = (status: number, payload: unknown) => {
      response.statusCode = status
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(payload))
    }
    if (request.url === '/api/cli/projects') return json(200, PROJECTS)
    if (request.url === '/api/cli/skills/taken12345/copy')
      return json(409, {
        error: {
          code: 'skill_name_taken',
          message:
            'You already have a skill named "weekly-report" there, and a copy needs its own name.',
          details: { skill: { id: 'own1234567', name: 'weekly-report' } },
        },
      })
    if (request.url !== '/api/cli/skills/skl1234567/copy')
      return json(404, { error: { code: 'not-found', message: 'Not found.' } })
    const { project_id } = JSON.parse(body) as { project_id?: string }
    return json(200, project_id ? { ...COPIED, visibility: 'project' } : COPIED)
  }
}

const run = (baseUrl: string, ...args: string[]) =>
  runAsync(['skill', 'copy', ...args, '--base-url', baseUrl, '--json'], env())

test('skill copy asks for a copy in your own space, or in the project named by --project', async () => {
  const served: string[] = []
  await withServer(copyServer(served), async (baseUrl) => {
    assert.deepEqual(
      expectSuccess(await run(baseUrl, 'skl1234567'), 'skill copy').data,
      COPIED,
    )
    expectSuccess(
      await run(baseUrl, 'https://artifactshare.test/a/skl1234567'),
      'skill copy',
    )
    expect(
      expectSuccess(
        await run(baseUrl, 'skl1234567', '--project', 'Team skills'),
        'skill copy',
      ).data,
    ).toMatchObject({ visibility: 'project' })
  })
  assert.deepEqual(served, [
    'POST /api/cli/skills/skl1234567/copy {}',
    'POST /api/cli/skills/skl1234567/copy {}',
    'GET /api/cli/projects',
    'POST /api/cli/skills/skl1234567/copy {"project_id":"prj1"}',
  ])
})

test('skill copy names a taken name with the skill that has it, and an unknown skill as not found', async () => {
  await withServer(copyServer([]), async (baseUrl) => {
    const taken = expectFailure(await run(baseUrl, 'taken12345'), {
      command: 'skill copy',
      code: 'skill_name_taken',
    })
    expect(taken.error.details).toEqual({
      skill: { id: 'own1234567', name: 'weekly-report' },
    })
    expect(taken.error.hint).toContain('--project')
    expectFailure(await run(baseUrl, 'unknown123'), {
      command: 'skill copy',
      code: 'target_not_found',
    })
  })
})

test('skill copy checks its arguments before any request', async () => {
  const served: string[] = []
  await withServer(copyServer(served), async (baseUrl) => {
    for (const args of [[], ['skl1234567', 'extra']])
      expectFailure(await run(baseUrl, ...args), {
        command: 'skill copy',
        code: 'validation_failed',
      })
  })
  assert.deepEqual(served, [])
})

test('skill copy for people says who can open the copy, that the original does not update it, and how to change it and use it', () => {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  writeSuccess('skill copy', COPIED, { json: false })
  writeSuccess('skill copy', { ...COPIED, created: false }, { json: false })
  const [made, again] = write.mock.calls.map((call) => String(call[0]))
  expect(made).toBe(
    [
      'Made your own copy of "weekly-report" v4 as "weekly-report". Only you can open it.',
      'Later versions of the original do not reach the copy.',
      'https://artifactshare.test/a/cpy1234567',
      '',
      'To change it, publish a folder to it; to have your AI use it, make it your default:',
      '  npx --yes @artifactshare/cli skill publish <folder> --to cpy1234567',
      '  npx --yes @artifactshare/cli skill default set cpy1234567',
      '',
    ].join('\n'),
  )
  expect(again).toMatch(
    /^You already copied "weekly-report" v4 as "weekly-report"\./u,
  )
})
