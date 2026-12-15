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

const OLIVIA = {
  id: 'owner1',
  name: 'Olivia',
  email: 'olivia@example.com',
  kind: 'human',
}
const KEEPER = {
  id: 'bot1',
  name: 'Keeper',
  email: 'keeper@example.com',
  kind: 'bot',
}
const TRANSFERRED = {
  skill: { id: 'skl1234567', name: 'weekly-report' },
  owner: KEEPER,
  maintainers: [{ ...OLIVIA, added_at: '2026-12-13T00:00:00.000Z' }],
  can_manage: true,
  changed: true,
  previous_owner: OLIVIA,
  kept_previous: true,
}

let configHome: string

beforeEach(async () => {
  configHome = await mkdtemp(join(tmpdir(), 'artifactshare-cli-transfer-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(configHome, { recursive: true, force: true })
})

const env = () => ({
  ARTIFACTSHARE_TOKEN: 'test-token',
  ARTIFACTSHARE_CONFIG_HOME: configHome,
})

function transferServer(served: string[]) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const body = await collectBody(request)
    served.push(`${request.method} ${request.url} ${body}`.trimEnd())
    const json = (status: number, payload: unknown) => {
      response.statusCode = status
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(payload))
    }
    if (request.url !== '/api/cli/skills/skl1234567/owner')
      return json(404, { error: { code: 'not-found', message: 'Not found.' } })
    const sent = JSON.parse(body) as { to: string; keep_previous: boolean }
    const refusals: Record<string, [number, unknown]> = {
      'stranger@example.org': [
        404,
        {
          code: 'skill_recipient_not_found',
          message: 'No active member or running bot has that email.',
        },
      ],
      'private@example.com': [
        409,
        {
          code: 'skill_recipient_cannot_open',
          message: 'Private cannot open this skill.',
          details: { person: { ...OLIVIA, email: 'private@example.com' } },
        },
      ],
      'keeper@example.com': [
        409,
        {
          code: 'skill_recipient_needs_project',
          message: 'Keeper is a bot, and bots own skills only in projects.',
          details: { person: KEEPER },
        },
      ],
      'forbidden@example.com': [
        403,
        {
          code: 'forbidden',
          message:
            "Only the skill's owner and workspace admins can transfer it. Ask Olivia, its owner.",
          details: { owner_name: 'Olivia' },
        },
      ],
    }
    const refusal = refusals[sent.to]
    if (refusal) return json(refusal[0], { error: refusal[1] })
    return json(200, {
      ...TRANSFERRED,
      maintainers: sent.keep_previous ? TRANSFERRED.maintainers : [],
      kept_previous: sent.keep_previous,
    })
  }
}

const run = (baseUrl: string, ...args: string[]) =>
  runAsync(
    ['skill', 'transfer', ...args, '--base-url', baseUrl, '--json'],
    env(),
  )

test('skill transfer keeps the previous owner unless --no-keep says not to', async () => {
  const served: string[] = []
  await withServer(transferServer(served), async (baseUrl) => {
    assert.deepEqual(
      expectSuccess(
        await run(baseUrl, 'skl1234567', '--to', 'bot1'),
        'skill transfer',
      ).data,
      TRANSFERRED,
    )
    expect(
      expectSuccess(
        await run(
          baseUrl,
          'https://artifactshare.test/skills/skl1234567',
          '--to',
          'bot1',
          '--no-keep',
        ),
        'skill transfer',
      ).data,
    ).toMatchObject({ kept_previous: false, maintainers: [] })
  })
  assert.deepEqual(served, [
    'POST /api/cli/skills/skl1234567/owner {"to":"bot1","keep_previous":true}',
    'POST /api/cli/skills/skl1234567/owner {"to":"bot1","keep_previous":false}',
  ])
})

test('skill transfer names each refusal with its own code', async () => {
  await withServer(transferServer([]), async (baseUrl) => {
    const to = (who: string) => run(baseUrl, 'skl1234567', '--to', who)
    expectFailure(await to('stranger@example.org'), {
      command: 'skill transfer',
      code: 'skill_recipient_not_found',
    })
    const cannotOpen = expectFailure(await to('private@example.com'), {
      command: 'skill transfer',
      code: 'skill_recipient_cannot_open',
    })
    expect(cannotOpen.error.details).toEqual({
      person: { ...OLIVIA, email: 'private@example.com' },
    })
    expectFailure(await to('keeper@example.com'), {
      command: 'skill transfer',
      code: 'skill_recipient_needs_project',
    })
    const forbidden = expectFailure(await to('forbidden@example.com'), {
      command: 'skill transfer',
      code: 'forbidden',
    })
    expect(forbidden.error.message).toContain('Ask Olivia')
  })
})

test('skill transfer checks its arguments before any request', async () => {
  const served: string[] = []
  await withServer(transferServer(served), async (baseUrl) => {
    for (const args of [
      ['--to', 'bot1'],
      ['skl1234567'],
      ['skl1234567', '--to', ' '],
      ['skl1234567', 'bot1'],
    ])
      expectFailure(await run(baseUrl, ...args), {
        command: 'skill transfer',
        code: 'validation_failed',
      })
  })
  assert.deepEqual(served, [])
})

test('skill transfer for people says who owns the skill now and what stayed', () => {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  writeSuccess('skill transfer', TRANSFERRED, { json: false })
  writeSuccess(
    'skill transfer',
    { ...TRANSFERRED, maintainers: [], kept_previous: false },
    { json: false },
  )
  writeSuccess(
    'skill transfer',
    {
      ...TRANSFERRED,
      owner: OLIVIA,
      maintainers: [],
      changed: false,
      kept_previous: false,
    },
    { json: false },
  )
  const [kept, dropped, same] = write.mock.calls.map((call) => String(call[0]))
  expect(kept).toBe(
    [
      'Keeper <keeper@example.com> (bot) now owns "weekly-report". Olivia <olivia@example.com> stays as a maintainer.',
      'Its defaults, versions, sharing, and GitHub following stay as they were.',
      '',
      'Who can update "weekly-report"',
      '  Owner: Keeper <keeper@example.com> (bot)',
      '  Maintainers:',
      '    Olivia <olivia@example.com> (owner1)',
      '  Workspace admins can also update it.',
      '',
    ].join('\n'),
  )
  expect(dropped).toContain(
    'Olivia <olivia@example.com> is no longer a maintainer.',
  )
  expect(same).toMatch(
    /^Olivia <olivia@example\.com> already owns the skill; nothing changed\./u,
  )
})
