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

const OWNER = {
  id: 'owner1',
  name: 'Olivia',
  email: 'olivia@example.com',
  kind: 'human',
}
const SATO = {
  id: 'sato1',
  name: 'Sato',
  email: 'sato@example.com',
  kind: 'human',
}
const LIST = {
  skill: { id: 'skl1234567', name: 'weekly-report' },
  owner: OWNER,
  maintainers: [{ ...SATO, added_at: '2026-12-01T00:00:00.000Z' }],
  can_manage: true,
}

let configHome: string

beforeEach(async () => {
  configHome = await mkdtemp(join(tmpdir(), 'artifactshare-cli-maintainers-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(configHome, { recursive: true, force: true })
})

const env = () => ({
  ARTIFACTSHARE_TOKEN: 'test-token',
  ARTIFACTSHARE_CONFIG_HOME: configHome,
})

function maintainersServer(served: string[]) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const body = await collectBody(request)
    served.push(`${request.method} ${request.url} ${body}`.trimEnd())
    const json = (status: number, payload: unknown) => {
      response.statusCode = status
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(payload))
    }
    if (request.url !== '/api/cli/skills/skl1234567/maintainers')
      return json(404, { error: { code: 'not-found', message: 'Not found.' } })
    if (request.method === 'GET') return json(200, LIST)
    const change = JSON.parse(body) as { add?: string; remove?: string }
    if (change.add === 'stranger@example.org')
      return json(404, {
        error: {
          code: 'skill_maintainer_not_found',
          message: 'No active member or bot has that email or user ID.',
        },
      })
    if (change.add === 'private@example.com')
      return json(409, {
        error: {
          code: 'skill_maintainer_cannot_open',
          message: 'Private cannot open this skill.',
          details: { person: { ...SATO, email: 'private@example.com' } },
        },
      })
    if (change.add === 'forbidden@example.com')
      return json(403, {
        error: {
          code: 'forbidden',
          message:
            "Only the skill's owner and workspace admins can change its maintainers. Ask Olivia, its owner.",
          details: { owner_name: 'Olivia' },
        },
      })
    return json(200, {
      ...LIST,
      maintainers: change.add ? LIST.maintainers : [],
      changed: true,
      person: SATO,
    })
  }
}

test('skill maintainers lists, adds, and removes through one route', async () => {
  const served: string[] = []
  await withServer(maintainersServer(served), async (baseUrl) => {
    const run = (...args: string[]) =>
      runAsync(
        ['skill', 'maintainers', ...args, '--base-url', baseUrl, '--json'],
        env(),
      )
    assert.deepEqual(
      expectSuccess(await run('list', 'skl1234567'), 'skill maintainers').data,
      LIST,
    )
    expect(
      expectSuccess(
        await run(
          'add',
          'https://artifactshare.test/a/skl1234567',
          'sato@example.com',
        ),
        'skill maintainers',
      ).data,
    ).toMatchObject({ action: 'add', changed: true, person: SATO })
    expect(
      expectSuccess(
        await run('remove', 'skl1234567', 'sato1'),
        'skill maintainers',
      ).data,
    ).toMatchObject({ action: 'remove', changed: true, maintainers: [] })
  })
  assert.deepEqual(served, [
    'GET /api/cli/skills/skl1234567/maintainers',
    'POST /api/cli/skills/skl1234567/maintainers {"add":"sato@example.com"}',
    'POST /api/cli/skills/skl1234567/maintainers {"remove":"sato1"}',
  ])
})

test('skill maintainers names each refusal with its own code', async () => {
  await withServer(maintainersServer([]), async (baseUrl) => {
    const add = (who: string) =>
      runAsync(
        [
          'skill',
          'maintainers',
          'add',
          'skl1234567',
          who,
          '--base-url',
          baseUrl,
          '--json',
        ],
        env(),
      )
    expectFailure(await add('stranger@example.org'), {
      command: 'skill maintainers',
      code: 'skill_maintainer_not_found',
    })
    const cannotOpen = expectFailure(await add('private@example.com'), {
      command: 'skill maintainers',
      code: 'skill_maintainer_cannot_open',
    })
    expect(cannotOpen.error.details).toEqual({
      person: { ...SATO, email: 'private@example.com' },
    })
    const forbidden = expectFailure(await add('forbidden@example.com'), {
      command: 'skill maintainers',
      code: 'forbidden',
    })
    expect(forbidden.error.message).toContain('Ask Olivia')
  })
})

test('skill maintainers checks its arguments before any request', async () => {
  const served: string[] = []
  await withServer(maintainersServer(served), async (baseUrl) => {
    const run = (...args: string[]) =>
      runAsync(
        ['skill', 'maintainers', ...args, '--base-url', baseUrl, '--json'],
        env(),
      )
    for (const args of [
      ['invite', 'skl1234567', 'sato@example.com'],
      ['list'],
      ['list', 'skl1234567', 'sato@example.com'],
      ['add', 'skl1234567'],
    ])
      expectFailure(await run(...args), {
        command: 'skill maintainers',
        code: 'validation_failed',
      })
  })
  assert.deepEqual(served, [])
})

test('skill maintainers for people says who can update the skill and what changed', () => {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  writeSuccess('skill maintainers', LIST, { json: false })
  writeSuccess(
    'skill maintainers',
    { action: 'add', ...LIST, changed: false, person: SATO },
    { json: false },
  )
  writeSuccess(
    'skill maintainers',
    {
      action: 'remove',
      ...LIST,
      can_manage: false,
      changed: false,
      person: null,
    },
    { json: false },
  )
  const [listed, again, notOne] = write.mock.calls.map((call) =>
    String(call[0]),
  )
  expect(listed).toBe(
    [
      'Who can update "weekly-report"',
      '  Owner: Olivia <olivia@example.com>',
      '  Maintainers:',
      '    Sato <sato@example.com> (sato1)',
      '  Workspace admins can also update it.',
      '',
    ].join('\n'),
  )
  expect(again).toMatch(
    /^Sato <sato@example\.com> is already a maintainer; nothing changed\.\n\nWho can update/u,
  )
  expect(notOne).toMatch(/^That person is not a maintainer; nothing changed\./u)
  expect(notOne).toContain(
    "Only the skill's owner and workspace admins can add or remove maintainers.",
  )
})
