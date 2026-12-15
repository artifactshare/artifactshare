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

const COMMIT = 'a'.repeat(40)
const RESTORED = {
  id: 'skl1234567',
  name: 'weekly-report',
  url: 'https://artifactshare.test/skills/skl1234567',
  version_id: 'ver3',
  version_number: 3,
  folder_sha256: 'b'.repeat(64),
  restored_from: 1,
  changed: true,
  source: null,
  stopped_following: false,
}
const FOLLOWED = {
  ...RESTORED,
  source: {
    repository: 'acme/skills',
    path: 'skills/weekly',
    ref: 'main',
    commit: COMMIT,
    url: `https://github.com/acme/skills/tree/${COMMIT}/skills/weekly`,
    follows: false,
  },
  stopped_following: true,
}

let configHome: string

beforeEach(async () => {
  configHome = await mkdtemp(join(tmpdir(), 'artifactshare-cli-restore-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(configHome, { recursive: true, force: true })
})

const env = () => ({
  ARTIFACTSHARE_TOKEN: 'test-token',
  ARTIFACTSHARE_CONFIG_HOME: configHome,
})

function restoreServer(served: string[]) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const body = await collectBody(request)
    served.push(`${request.method} ${request.url} ${body}`.trimEnd())
    const json = (status: number, payload: unknown) => {
      response.statusCode = status
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(payload))
    }
    if (request.url !== '/api/cli/skills/skl1234567/restore')
      return json(404, { error: { code: 'not-found', message: 'Not found.' } })
    const { version } = JSON.parse(body) as { version: number }
    if (version === 9)
      return json(404, {
        error: {
          code: 'skill_version_not_found',
          message: 'This skill has no version 9.',
        },
      })
    if (version === 2)
      return json(403, {
        error: {
          code: 'skill_write_forbidden',
          message:
            "Only the skill's owner, its maintainers, and workspace admins can change this skill. Ask Olivia, its owner.",
          details: { owner_name: 'Olivia' },
        },
      })
    return json(200, RESTORED)
  }
}

const run = (baseUrl: string, ...args: string[]) =>
  runAsync(
    ['skill', 'restore', ...args, '--base-url', baseUrl, '--json'],
    env(),
  )

test('skill restore sends the version number and returns the new version', async () => {
  const served: string[] = []
  await withServer(restoreServer(served), async (baseUrl) => {
    assert.deepEqual(
      expectSuccess(
        await run(baseUrl, 'skl1234567', '--skill-version', '1'),
        'skill restore',
      ).data,
      RESTORED,
    )
    expectSuccess(
      await run(
        baseUrl,
        'https://artifactshare.test/skills/skl1234567/files/SKILL.md',
        '--skill-version',
        '1',
      ),
      'skill restore',
    )
  })
  assert.deepEqual(served, [
    'POST /api/cli/skills/skl1234567/restore {"version":1}',
    'POST /api/cli/skills/skl1234567/restore {"version":1}',
  ])
})

test('skill restore names each refusal with its own code', async () => {
  await withServer(restoreServer([]), async (baseUrl) => {
    const missing = expectFailure(
      await run(baseUrl, 'skl1234567', '--skill-version', '9'),
      { command: 'skill restore', code: 'skill_version_not_found' },
    )
    expect(missing.error.hint).toContain('skill get <skill> --json')
    const forbidden = expectFailure(
      await run(baseUrl, 'skl1234567', '--skill-version', '2'),
      { command: 'skill restore', code: 'skill_write_forbidden' },
    )
    expect(forbidden.error.message).toContain('Ask Olivia')
  })
})

test('skill restore checks its arguments before any request', async () => {
  const served: string[] = []
  await withServer(restoreServer(served), async (baseUrl) => {
    for (const args of [
      ['--skill-version', '1'],
      ['skl1234567'],
      ['skl1234567', '--skill-version', '0'],
      ['skl1234567', '--skill-version', 'latest'],
      ['skl1234567', '2', '--skill-version', '1'],
    ])
      expectFailure(await run(baseUrl, ...args), {
        command: 'skill restore',
        code: 'validation_failed',
      })
  })
  assert.deepEqual(served, [])
})

test('skill restore for people says which version is back, that every AI reads it next, and how to follow GitHub again', () => {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  writeSuccess('skill restore', RESTORED, { json: false })
  writeSuccess('skill restore', FOLLOWED, { json: false })
  writeSuccess(
    'skill restore',
    { ...RESTORED, changed: false },
    { json: false },
  )
  const [plain, followed, same] = write.mock.calls.map((call) =>
    String(call[0]),
  )
  expect(plain).toBe(
    [
      'Restored v1 of "weekly-report" as v3.',
      'Every AI that uses the skill reads v3 from its next request.',
      'https://artifactshare.test/skills/skl1234567',
      '',
    ].join('\n'),
  )
  expect(followed).toContain(
    'It no longer follows GitHub, so the next commit does not replace v3.',
  )
  expect(followed).toContain(
    'skill publish github:acme/skills/skills/weekly@main --to skl1234567 --follow',
  )
  expect(same).toMatch(
    /^"weekly-report" already has the files of v1 as v3; nothing changed\./u,
  )
})
