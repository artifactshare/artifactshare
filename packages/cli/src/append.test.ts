import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import {
  expectFailure,
  expectSuccess,
  run,
  runAsync,
  withServer,
} from './test/helpers.js'

test('append rejects an empty file before authentication', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-empty-'))
  const path = join(dir, 'empty.md')
  await writeFile(path, '')

  const result = await runAsync(['append', 'abc123def4', path, '--json'])

  const payload = expectFailure(result, {
    command: 'append',
    code: 'validation_failed',
  })
  assert.match(payload.error.message, /non-empty file/i)
})

test('append refuses a PDF file before authentication', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-pdf-'))
  const path = join(dir, 'report.pdf')
  await writeFile(path, '%PDF-1.4\n%%EOF\n')

  const result = await runAsync(['append', 'abc123def4', path, '--json'])

  const payload = expectFailure(result, {
    command: 'append',
    code: 'validation_failed',
  })
  assert.match(payload.error.message, /does not support PDF/)
})

test('append refuses an MP4 video before authentication', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-mp4-'))
  const path = join(dir, 'Demo.MP4')
  await writeFile(
    path,
    Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom')]),
  )

  const result = await runAsync(['append', 'abc123def4', path, '--json'])

  const payload = expectFailure(result, {
    command: 'append',
    code: 'validation_failed',
  })
  assert.match(payload.error.message, /does not support video/)
  assert.match(payload.error.hint, /update <artifact> <file\.mp4>/)
})

test('append sends Markdown whose text starts with the PDF header', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-pdf-text-'))
  const path = join(dir, 'section.md')
  await writeFile(path, '%PDF- is the required PDF header.\n')

  await withServer(
    async (request, response) => {
      let body = ''
      for await (const chunk of request) body += chunk
      assert.deepEqual(JSON.parse(body), {
        content: '%PDF- is the required PDF header.\n',
      })
      // Every CLI request names the newer artifact kinds it can parse.
      assert.equal(
        request.headers['x-artifactshare-artifact-kinds'],
        'pdf, video, skill',
      )
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          id: 'abc123def4',
          shareUrl: 'https://artifactshare.test/a/abc123def4',
          versionId: 'version2',
          artifactKind: 'markdown_page',
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync([
        'append',
        'abc123def4',
        path,
        '--base-url',
        baseUrl,
        '--token',
        'token',
        '--json',
      ])
      expectSuccess(result, 'append')
    },
  )
})

test('append sends UTF-8 content and returns the new version', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-'))
  const path = join(dir, 'section.md')
  await writeFile(path, '\n## Added')

  await withServer(
    async (request, response) => {
      let body = ''
      for await (const chunk of request) body += chunk
      assert.equal(request.url, '/api/cli/artifacts/abc123def4/append')
      assert.deepEqual(JSON.parse(body), { content: '\n## Added' })
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          id: 'abc123def4',
          shareUrl: 'https://artifactshare.test/a/abc123def4',
          versionId: 'version2',
          artifactKind: 'markdown_page',
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync([
        'append',
        'abc123def4',
        path,
        '--base-url',
        baseUrl,
        '--token',
        'token',
        '--json',
      ])
      const payload = expectSuccess(result, 'append')
      assert.equal(payload.data.version.id, 'version2')
      assert.equal(payload.data.result.appended, true)
    },
  )
})

test('append does not recommend a blind retry after a network failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-network-'))
  const path = join(dir, 'section.md')
  await writeFile(path, 'added')

  const result = await runAsync([
    'append',
    'abc123def4',
    path,
    '--base-url',
    'http://127.0.0.1:1',
    '--token',
    'token',
    '--json',
  ])

  const payload = expectFailure(result, {
    command: 'append',
    code: 'append_outcome_unknown',
  })
  assert.equal(payload.error.recovery?.kind, 'run_command')
  assert.match(payload.error.hint, /artifacts get abc123def4/)
})

test('append maps a proven version conflict to a safe retry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-conflict-'))
  const path = join(dir, 'section.md')
  await writeFile(path, 'added')

  await withServer(
    (_request, response) => {
      response.statusCode = 409
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: {
            code: 'version_conflict',
            message: 'The artifact changed before append.',
            details: { current_version_id: 'current-v2' },
          },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync([
        'append',
        'abc123def4',
        path,
        '--base-url',
        baseUrl,
        '--token',
        'token',
        '--json',
      ])
      const payload = expectFailure(result, {
        command: 'append',
        code: 'version_conflict',
      })
      assert.equal(payload.error.details?.current_version_id, 'current-v2')
      assert.equal(payload.error.recovery?.kind, 'retry_later')
    },
  )
})

test('append preserves the static-site rejection as a change-input error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-site-'))
  const path = join(dir, 'section.html')
  await writeFile(path, '<p>added</p>')

  await withServer(
    (_request, response) => {
      response.statusCode = 403
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: {
            code: 'copy-forbidden',
            message:
              'Static sites are not supported; append only works for a single Markdown or HTML artifact. Use update to replace the full source.',
          },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync([
        'append',
        'abc123def4',
        path,
        '--base-url',
        baseUrl,
        '--token',
        'token',
        '--json',
      ])
      const payload = expectFailure(result, {
        command: 'append',
        code: 'artifact_kind_mismatch',
      })
      assert.equal(payload.error.recovery?.kind, 'change_input')
      assert.match(payload.error.hint, /Use update to replace the full source/)
    },
  )
})

test('append reports traversal and missing paths before authentication', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-boundary-'))
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'regular.txt'), 'selected')
  for (const [input, reason] of [
    ['regular.txt/../missing.md', 'parent_traversal'],
    ['missing.md', 'not_found'],
  ]) {
    const result = run(
      ['append', 'abc123def4', input!, '--json'],
      { ARTIFACTSHARE_TOKEN: '' },
      { cwd: dir },
    )
    const payload = expectFailure(result, {
      command: 'append',
      code: 'validation_failed',
    })
    assert.equal(payload.error.details.reason, reason)
    assert.equal(payload.error.details.path, input)
    assert.ok(payload.error.message.includes(input!))
  }
})

test('append directory has single-file recovery before authentication', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-directory-'))
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const result = await runAsync(['append', 'abc123def4', dir, '--json'])
  const payload = expectFailure(result, {
    command: 'append',
    code: 'validation_failed',
  })
  assert.match(payload.error.message, /Path must be a non-empty file\./)
  assert.ok(payload.error.message.includes(dir))
  assert.equal(
    payload.error.hint,
    'Append supports one non-empty UTF-8 file for Markdown or HTML artifacts.',
  )
  assert.equal(payload.error.details.path, dir)
  assert.equal(payload.error.details.reason, 'invalid_type')
})

for (const [args, header, value] of [
  [['--skill', 'skillabc12'], 'x-artifactshare-followed-skill', 'skillabc12'],
  [['--without-skill'], 'x-artifactshare-without-skill', '1'],
] as const)
  for (const command of ['append', 'update'])
    test(`${command} ${args[0]} tells the server which skill the version used`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'artifactshare-append-skill-'))
      const path = join(dir, 'section.md')
      await writeFile(path, '\n## Added')
      const seen: Array<string | string[] | undefined> = []

      await withServer(
        async (request, response) => {
          for await (const chunk of request) void chunk
          seen.push(request.headers[header])
          response.setHeader('content-type', 'application/json')
          response.end(
            JSON.stringify({
              id: 'abc123def4',
              shareUrl: 'https://artifactshare.test/a/abc123def4',
              versionId: 'version2',
              artifactKind: 'markdown_page',
            }),
          )
        },
        async (baseUrl) => {
          for (const extra of [args, []])
            expectSuccess(
              await runAsync([
                command,
                'abc123def4',
                path,
                ...extra,
                '--base-url',
                baseUrl,
                '--token',
                'token',
                '--json',
              ]),
              command,
            )
        },
      )
      assert.deepEqual(seen, [value, undefined])
    })
