import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { writeSuccess } from './output.js'
import { expectSuccess, runAsync, withServer } from './test/helpers.js'

const DIFFERENT = {
  status: 'different_skill',
  used: { skill_id: 'memo000001', name: 'memo', version: 1 },
  expected: { skill_id: 'report0001', name: 'weekly-report', version: 2 },
  message:
    'This version followed memo v1, not the destination default skill weekly-report v2. Ask the user whether to rewrite it.',
}

afterEach(() => {
  vi.restoreAllMocks()
})

function writeJson(response: ServerResponse, body: unknown) {
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify(body))
}

async function tempFile(name: string, content: string) {
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-skill-check-'))
  const path = join(root, name)
  await writeFile(path, content)
  return { path, cleanup: () => rm(root, { recursive: true, force: true }) }
}

test.each([
  ['with', { skill_check: DIFFERENT }],
  ['without', {}],
])(
  'share --json passes through a response %s skill_check',
  async (_label, extra) => {
    const file = await tempFile('report.md', '# Report\n')
    await withServer(
      (request, response) => {
        if (request.url === '/api/cli/whoami')
          return writeJson(response, {
            workspace: { visibility_available: true },
          })
        request.resume()
        request.on('end', () =>
          writeJson(response, {
            id: 'abc123def4',
            versionId: 'v1',
            artifactKind: 'markdown_page',
            visibility: 'workspace',
            link_expires_at: null,
            shareUrl: 'https://artifactshare.test/a/abc123def4',
            ...extra,
          }),
        )
      },
      async (baseUrl) => {
        const result = await runAsync(
          ['share', file.path, '--base-url', baseUrl, '--json'],
          { ARTIFACTSHARE_TOKEN: 'test-token' },
        )
        const payload = expectSuccess(result, 'share')
        if ('skill_check' in extra) {
          assert.deepEqual(payload.data.skill_check, DIFFERENT)
          assert.deepEqual(JSON.parse(result.stderr), {
            schema_version: 2,
            warning: {
              code: 'skill_check_different_skill',
              message: DIFFERENT.message,
            },
          })
        } else {
          assert.ok(!('skill_check' in payload.data))
          assert.equal(result.stderr, '')
        }
      },
    )
    await file.cleanup()
  },
)

test('update and append --json pass skill_check through', async () => {
  const file = await tempFile('report.md', '# Report\n')
  await withServer(
    (request, response) => {
      request.resume()
      request.on('end', () =>
        writeJson(response, {
          id: 'abc123def4',
          versionId: 'v2',
          shareUrl: 'https://artifactshare.test/a/abc123def4',
          artifactKind: 'markdown_page',
          skill_check: DIFFERENT,
        }),
      )
    },
    async (baseUrl) => {
      for (const command of ['update', 'append']) {
        const result = await runAsync(
          [command, 'abc123def4', file.path, '--base-url', baseUrl, '--json'],
          { ARTIFACTSHARE_TOKEN: 'test-token' },
        )
        assert.deepEqual(
          expectSuccess(result, command).data.skill_check,
          DIFFERENT,
        )
      }
    },
  )
  await file.cleanup()
})

test('a skill check that needs action goes to stderr in both output modes', () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const stderr = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation(() => true)
  const shared = {
    artifact: { id: 'abc123def4', url: 'https://artifactshare.test/a/abc' },
    destination: { type: 'project', project_id: 'p1' },
    share: { visibility: 'project' },
  }
  const notRead = {
    status: 'not_read',
    expected: DIFFERENT.expected,
    message:
      'No skill was read in the 2 hours before this share. If so, read it with `skill get`, then replace this version at the same URL with `update`.',
  }

  writeSuccess('share', { ...shared, skill_check: DIFFERENT }, { json: false })
  expect(stderr).toHaveBeenCalledWith(`Skill check: ${DIFFERENT.message}\n`)

  stderr.mockClear()
  writeSuccess('update', { ...shared, skill_check: notRead }, { json: true })
  expect(stderr).toHaveBeenCalledWith(
    `${JSON.stringify({ schema_version: 2, warning: { code: 'skill_check_not_read', message: notRead.message } })}\n`,
  )

  stderr.mockClear()
  for (const json of [false, true])
    writeSuccess(
      'update',
      {
        ...shared,
        skill_check: { ...DIFFERENT, status: 'match', message: 'Matched.' },
      },
      { json },
    )
  expect(stderr).not.toHaveBeenCalled()
})
