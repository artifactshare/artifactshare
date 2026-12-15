import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'vitest'
import {
  collectBody,
  expectFailure,
  expectSuccess,
  run,
  runAsync,
  withServer,
} from './test/helpers.js'
import { formParts } from './test/server.js'

let folder: string

const PUBLISHED = {
  id: 'skl1234567',
  name: 'weekly-report',
  url: 'https://artifactshare.test/skills/skl1234567',
  version_id: 'ver1',
  version_number: 2,
  folder_sha256: 'Ms5OiCRjTdYZj3vncQxT81dHFZO9nghWhoEphXvBBc8',
  visibility: 'private',
  created: false,
  changed: true,
  source: null,
  stopped_following: false,
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'artifactshare-cli-skill-'))
  await mkdir(join(folder, 'scripts'))
  await writeFile(
    join(folder, 'SKILL.md'),
    '---\nname: weekly-report\ndescription: Writes the weekly report.\n---\n# Weekly report\n',
  )
  await writeFile(join(folder, 'scripts/count.py'), 'print(1)\n')
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

test('skill publish uploads the folder and reports the version and folder hash', async () => {
  const requests: Array<{
    method: string | undefined
    url: string | undefined
    body: string
  }> = []
  await withServer(
    async (request, response) => {
      requests.push({
        method: request.method,
        url: request.url,
        body: await collectBody(request),
      })
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(PUBLISHED))
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['skill', 'publish', folder, '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )
      const payload = expectSuccess(result, 'skill publish')
      assert.deepEqual(payload.data, {
        artifact: {
          id: 'skl1234567',
          url: 'https://artifactshare.test/skills/skl1234567',
          kind: 'skill',
          name: 'weekly-report',
        },
        version: {
          id: 'ver1',
          number: 2,
          folder_sha256: 'Ms5OiCRjTdYZj3vncQxT81dHFZO9nghWhoEphXvBBc8',
        },
        result: { created: false, changed: true, stopped_following: false },
        source: null,
        share: { visibility: 'private' },
      })
    },
  )
  assert.equal(requests.length, 1)
  assert.equal(requests[0]!.method, 'POST')
  assert.equal(requests[0]!.url, '/api/cli/skills')
  const parts = formParts(requests[0]!.body)
  assert.deepEqual(parts.map((part) => [part.name, part.filename]).sort(), [
    ['file', 'SKILL.md'],
    ['file', 'scripts/count.py'],
  ])
})

test('skill publish sends a GitHub folder as the source, without reading the disk, and reports what the skill follows', async () => {
  const source = {
    repository: 'artifactshare/skills',
    path: 'skills/dads',
    ref: 'main',
    commit: '0769e3eb068db5f4f9460b4f60bf03f25bb68d39',
    url: 'https://github.com/artifactshare/skills/tree/0769e3eb068db5f4f9460b4f60bf03f25bb68d39/skills/dads',
  }
  let posted = ''
  await withServer(
    async (request, response) => {
      posted = await collectBody(request)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ ...PUBLISHED, source }))
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'skill',
          'publish',
          'https://github.com/artifactshare/skills/tree/main/skills/dads',
          '--to',
          'https://artifactshare.test/skills/skl1234567',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )
      const payload = expectSuccess(result, 'skill publish')
      assert.deepEqual(payload.data.source, source)
    },
  )
  const parts = formParts(posted)
  assert.deepEqual(
    parts.map((part) => [part.name, part.value ?? part.filename]).sort(),
    [
      ['skill_id', 'skl1234567'],
      [
        'source',
        'https://github.com/artifactshare/skills/tree/main/skills/dads',
      ],
    ],
  )
})

test('skill publish --project sends the project id found by name', async () => {
  let posted = ''
  await withServer(
    async (request, response) => {
      response.setHeader('content-type', 'application/json')
      if (request.method === 'GET') {
        response.end(
          JSON.stringify({
            projects: [
              {
                id: 'prj1',
                name: 'Team skills',
                description: null,
                base_visibility: 'workspace',
                file_count: 0,
                updated_at: null,
              },
            ],
          }),
        )
        return
      }
      posted = await collectBody(request)
      response.end(JSON.stringify({ ...PUBLISHED, created: true }))
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'skill',
          'publish',
          folder,
          '--project',
          'Team skills',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )
      expectSuccess(result, 'skill publish')
    },
  )
  assert.deepEqual(
    formParts(posted).find((part) => part.name === 'container_id')?.value,
    'prj1',
  )
})

test('skill publish --to sends the skill id from a share URL', async () => {
  let posted = ''
  await withServer(
    async (request, response) => {
      posted = await collectBody(request)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(PUBLISHED))
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'skill',
          'publish',
          folder,
          '--to',
          `${baseUrl}/a/skl1234567`,
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )
      expectSuccess(result, 'skill publish')
    },
  )
  assert.equal(
    formParts(posted).find((part) => part.name === 'skill_id')?.value,
    'skl1234567',
  )
})

test('skill publish --to names a target that is not a skill', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 403
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: {
            code: 'copy-forbidden',
            message: 'The target artifact is not a skill.',
          },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'skill',
          'publish',
          folder,
          '--to',
          'site123456',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )
      const payload = expectFailure(result, {
        command: 'skill publish',
        code: 'artifact_kind_mismatch',
      })
      assert.equal(payload.error.message, 'The target artifact is not a skill.')
    },
  )
})

test('skill publish reports the SKILL.md problem the server found', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 400
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: {
            code: 'invalid-skill',
            message: 'SKILL.md: description is missing',
            details: { path: 'SKILL.md', problem: 'description is missing' },
          },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['skill', 'publish', folder, '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )
      const payload = expectFailure(result, {
        command: 'skill publish',
        code: 'invalid_skill',
      })
      assert.equal(payload.error.message, 'SKILL.md: description is missing')
      assert.deepEqual(payload.error.details, {
        path: 'SKILL.md',
        problem: 'description is missing',
      })
    },
  )
})

test('skill publish asks a person when the workspace has skills turned off', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 403
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: {
            code: 'feature-disabled',
            message: 'Skills are not enabled for this workspace.',
          },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['skill', 'publish', folder, '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )
      const payload = expectFailure(result, {
        command: 'skill publish',
        code: 'feature_disabled',
      })
      assert.equal(payload.error.requires_human, true)
    },
  )
})

test('skill publish refuses --project with --to before any request', () => {
  const result = run(
    [
      'skill',
      'publish',
      folder,
      '--project',
      'Team skills',
      '--to',
      'skl1234567',
      '--base-url',
      'http://127.0.0.1:9',
      '--json',
    ],
    { ARTIFACTSHARE_TOKEN: 'test-token' },
  )
  expectFailure(result, {
    command: 'skill publish',
    code: 'validation_failed',
  })
})

test('skill publish refuses a single file', () => {
  const result = run(
    [
      'skill',
      'publish',
      join(folder, 'SKILL.md'),
      '--base-url',
      'http://127.0.0.1:9',
      '--json',
    ],
    { ARTIFACTSHARE_TOKEN: 'test-token' },
  )
  const payload = expectFailure(result, {
    command: 'skill publish',
    code: 'validation_failed',
  })
  assert.equal(payload.error.message, 'A skill is published from a folder.')
})

test('skill publish --pin sends the choice with a GitHub folder', async () => {
  let posted = ''
  await withServer(
    async (request, response) => {
      posted = await collectBody(request)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ ...PUBLISHED, source: null }))
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'skill',
          'publish',
          'github:artifactshare/skills/skills/dads',
          '--pin',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )
      expectSuccess(result, 'skill publish')
    },
  )
  assert.deepEqual(
    formParts(posted)
      .map((part) => [part.name, part.value])
      .sort(),
    [
      ['follow', 'pin'],
      ['source', 'github:artifactshare/skills/skills/dads'],
    ],
  )
})

test('skill publish refuses --pin for a folder on this machine, and --follow with --pin', () => {
  for (const flags of [['--pin'], ['--follow', '--pin']]) {
    const target = flags.length === 1 ? folder : 'github:acme/skills/notes'
    const result = run(
      [
        'skill',
        'publish',
        target,
        ...flags,
        '--base-url',
        'http://127.0.0.1:9',
        '--json',
      ],
      { ARTIFACTSHARE_TOKEN: 'test-token' },
    )
    expectFailure(result, {
      command: 'skill publish',
      code: 'validation_failed',
    })
  }
})
