import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ServerResponse } from 'node:http'
import {
  mkdir,
  rm,
  mkdtemp,
  symlink,
  writeFile,
  readFile,
} from 'node:fs/promises'
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { runUpdate } from './command-runners/update.js'
import {
  collectBody,
  formParts,
  expectFailure,
  expectSuccess,
  run,
  runAsync,
  withServer,
} from './test/helpers.js'

const deviceAuthEnv = {
  ARTIFACTSHARE_TOKEN: '',
  ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
}

function writeJson(response: ServerResponse, body: unknown, status = 200) {
  response.statusCode = status
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify(body))
}

function mockDeviceCode(response: ServerResponse) {
  writeJson(response, {
    device_code: 'device-code-1',
    user_code: 'ABCD1234',
    verification_uri: 'https://artifactshare.test/device',
    verification_uri_complete:
      'https://artifactshare.test/device?user_code=ABCD1234',
    expires_in: 60,
    interval: 1,
  })
}

test('update --json fails with auth_required after local preparation', async (t) => {
  const uploadRoot = await mkdtemp(join(tmpdir(), 'upload-auth-'))
  t.onTestFinished(() => rm(uploadRoot, { recursive: true, force: true }))
  const uploadPath = join(uploadRoot, 'report.html')
  await writeFile(uploadPath, '<p>report</p>')
  const configHome = await mkdtemp(join(tmpdir(), 'artifactshare-update-auth-'))
  await withServer(
    (request, response) => {
      if (request.url === '/api/auth/device/code') {
        mockDeviceCode(response)
        return
      }
      response.statusCode = 404
      response.end()
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'update',
          'abc123def4',
          uploadPath,
          '--base-url',
          baseUrl,
          '--allow-plaintext-token-store',
          '--json',
        ],
        { ...deviceAuthEnv, ARTIFACTSHARE_CONFIG_HOME: configHome },
      )

      const payload = expectFailure(result, {
        command: 'update',
        code: 'auth_required',
      })
      assert.equal(payload.error.details?.user_code, 'ABCD1234')
      assert.equal(payload.error.details?.token_option, '--token')
    },
  )
})

test('update --json reuses pending device auth before approval', async (t) => {
  const uploadRoot = await mkdtemp(join(tmpdir(), 'upload-auth-'))
  t.onTestFinished(() => rm(uploadRoot, { recursive: true, force: true }))
  const uploadPath = join(uploadRoot, 'report.html')
  await writeFile(uploadPath, '<p>report</p>')
  const configHome = await mkdtemp(join(tmpdir(), 'artifactshare-update-auth-'))
  let deviceCodeRequests = 0
  await withServer(
    (request, response) => {
      if (request.url === '/api/auth/device/code') {
        deviceCodeRequests += 1
        mockDeviceCode(response)
        return
      }
      if (request.url === '/api/auth/device/token') {
        writeJson(response, { error: 'authorization_pending' }, 400)
        return
      }
      response.statusCode = 404
      response.end()
    },
    async (baseUrl) => {
      const env = { ...deviceAuthEnv, ARTIFACTSHARE_CONFIG_HOME: configHome }
      const args = [
        'update',
        'abc123def4',
        uploadPath,
        '--base-url',
        baseUrl,
        '--allow-plaintext-token-store',
        '--json',
      ]

      await runAsync(args, env)
      const second = await runAsync(args, env)
      const payload = expectFailure(second, {
        command: 'update',
        code: 'auth_required',
      })
      assert.equal(payload.error.details?.user_code, 'ABCD1234')
      assert.equal(deviceCodeRequests, 1)
    },
  )
})

test('share and update send the images a Markdown file refers to and report the rest', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'markdown-images-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const png = Buffer.from('89504e470d0a1a0a00', 'hex')
  await mkdir(join(root, 'docs/images'), { recursive: true })
  await mkdir(join(root, 'docs/.private'))
  await writeFile(join(root, 'secret.png'), png)
  await writeFile(join(root, 'docs/images/図 1.png'), png)
  await writeFile(join(root, 'docs/images/unused.png'), png)
  await writeFile(join(root, 'docs/images/fake.png'), 'not an image')
  await writeFile(join(root, 'docs/.private/key.png'), png)
  await writeFile(
    join(root, 'docs/images/huge.png'),
    Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]),
  )
  await symlink(join(root, 'secret.png'), join(root, 'docs/images/link.png'))
  const references = [
    'images/%E5%9B%B3%201.png',
    'images/fake.png',
    '.private/key.png',
    'images/huge.png',
    'images/link.png',
    'images/gone.png',
    '../secret.png',
    'images/kept.png',
    'https://example.com/web.png',
  ]
  const uploadPath = join(root, 'docs/note.md')
  await writeFile(
    uploadPath,
    references.map((path) => `![](${path})`).join('\n\n'),
  )
  const missing = [
    ['images/fake.png', 'unsupported_type'],
    ['.private/key.png', 'not_allowed'],
    ['images/huge.png', 'too_large'],
    ['images/link.png', 'not_allowed'],
    ['images/gone.png', 'not_found'],
    ['secret.png', 'not_found'],
  ].map(([path, reason]) => ({ path, reason }))
  const bodies: string[] = []
  await withServer(
    async (request, response) => {
      bodies.push(await collectBody(request))
      writeJson(response, {
        id: 'abc123def4',
        versionId: 'ver1234567',
        artifactKind: 'markdown_page',
        visibility: 'private',
        shareUrl: 'https://artifactshare.test/a/abc123def4',
        missing_images: missing.map(({ path }) => path),
      })
    },
    async (baseUrl) => {
      const env = { ARTIFACTSHARE_TOKEN: 'token' }
      const common = ['--base-url', baseUrl, '--json']
      for (const [command, args] of [
        ['share', ['share', uploadPath, '--home', '--visibility', 'private']],
        ['update', ['update', 'abc123def4', uploadPath]],
      ] as const) {
        const result = await runAsync([...args, ...common], env)
        const payload = expectSuccess(result, command)
        assert.deepEqual(payload.data.images, {
          sent: ['images/図 1.png'],
          missing,
        })
        assert.match(result.stderr, /"code":"images_missing"/)
      }
    },
  )
  assert.equal(bodies.length, 2)
  for (const body of bodies)
    assert.deepEqual(
      formParts(body)
        .filter((part) => part.name === 'image')
        .map((part) => Buffer.from(part.filename ?? '').toString()),
      ['images/図 1.png'],
    )
})

test('update --json clears denied pending device auth', async (t) => {
  const uploadRoot = await mkdtemp(join(tmpdir(), 'upload-auth-'))
  t.onTestFinished(() => rm(uploadRoot, { recursive: true, force: true }))
  const uploadPath = join(uploadRoot, 'report.html')
  await writeFile(uploadPath, '<p>report</p>')
  const configHome = await mkdtemp(join(tmpdir(), 'artifactshare-update-auth-'))
  await withServer(
    (request, response) => {
      if (request.url === '/api/auth/device/code') {
        mockDeviceCode(response)
        return
      }
      if (request.url === '/api/auth/device/token') {
        writeJson(response, { error: 'access_denied' }, 400)
        return
      }
      response.statusCode = 404
      response.end()
    },
    async (baseUrl) => {
      const env = { ...deviceAuthEnv, ARTIFACTSHARE_CONFIG_HOME: configHome }
      const args = [
        'update',
        'abc123def4',
        uploadPath,
        '--base-url',
        baseUrl,
        '--allow-plaintext-token-store',
        '--json',
      ]
      await runAsync(args, env)
      expectFailure(await runAsync(args, env), {
        command: 'update',
        code: 'auth_denied',
      })

      const pending = JSON.parse(
        await readFile(join(configHome, 'pending-device-auth.json'), 'utf8'),
      )
      assert.equal(pending[`${baseUrl}:default`], undefined)
    },
  )
})

test('update --json completes after pending device auth approval', async () => {
  const configHome = await mkdtemp(join(tmpdir(), 'artifactshare-update-auth-'))
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-update-file-'))
  const file = join(root, 'index.html')
  await writeFile(file, '<html></html>')
  const requests: string[] = []

  await withServer(
    (request, response) => {
      const url = request.url ?? ''
      requests.push(url)
      if (url === '/api/auth/device/code') {
        mockDeviceCode(response)
        return
      }
      if (url === '/api/auth/device/token') {
        writeJson(response, {
          access_token: 'session-token-1',
          token_type: 'Bearer',
        })
        return
      }
      if (url === '/api/cli/whoami') {
        writeJson(response, {
          user: { id: 'usr_1', email: 'person@example.com' },
          workspace: { id: 'wrk_1', hosted_domain: null },
        })
        return
      }
      if (url === '/api/cli/auth/refresh-credentials') {
        writeJson(response, {
          refresh_token: 'refresh-token-1',
          refresh_token_expires_at: '2026-12-31T00:00:00.000Z',
        })
        return
      }
      if (url === '/api/shareables/abc123def4/versions?label=Restructured') {
        request.resume()
        request.on('end', () => {
          writeJson(response, {
            id: 'abc123def4',
            versionId: 'ver123',
            shareUrl: 'http://127.0.0.1/a/abc123def4',
          })
        })
        return
      }
      response.statusCode = 404
      response.end()
    },
    async (baseUrl) => {
      const env = { ...deviceAuthEnv, ARTIFACTSHARE_CONFIG_HOME: configHome }
      const args = [
        'update',
        'abc123def4',
        file,
        '--label',
        'Restructured',
        '--base-url',
        baseUrl,
        '--allow-plaintext-token-store',
        '--json',
      ]

      expectFailure(await runAsync(args, env), {
        command: 'update',
        code: 'auth_required',
      })
      const completed = await runAsync(args, env)
      const payload = expectSuccess(completed, 'update')
      assert.equal(payload.data.version.id, 'ver123')
      assert.equal(payload.data.version.label, 'Restructured')
    },
  )

  assert.ok(
    requests.includes('/api/shareables/abc123def4/versions?label=Restructured'),
  )
})

test('update --json replaces expired pending device auth', async (t) => {
  const uploadRoot = await mkdtemp(join(tmpdir(), 'upload-auth-'))
  t.onTestFinished(() => rm(uploadRoot, { recursive: true, force: true }))
  const uploadPath = join(uploadRoot, 'report.html')
  await writeFile(uploadPath, '<p>report</p>')
  const configHome = await mkdtemp(join(tmpdir(), 'artifactshare-update-auth-'))
  let deviceCodeRequests = 0

  await withServer(
    (request, response) => {
      if (request.url === '/api/auth/device/code') {
        deviceCodeRequests += 1
        mockDeviceCode(response)
        return
      }
      response.statusCode = 404
      response.end()
    },
    async (baseUrl) => {
      await writeFile(
        join(configHome, 'pending-device-auth.json'),
        `${JSON.stringify({
          [`${baseUrl}:default`]: {
            base_url: baseUrl,
            profile: 'default',
            device_code: 'old-device-code',
            verification_uri: 'https://artifactshare.test/old',
            verification_uri_complete: null,
            user_code: 'OLD12345',
            expires_at: '2000-01-01T00:00:00.000Z',
            interval_seconds: 1,
            created_at: '2000-01-01T00:00:00.000Z',
          },
        })}\n`,
      )

      const result = await runAsync(
        [
          'update',
          'abc123def4',
          uploadPath,
          '--base-url',
          baseUrl,
          '--allow-plaintext-token-store',
          '--json',
        ],
        { ...deviceAuthEnv, ARTIFACTSHARE_CONFIG_HOME: configHome },
      )
      const payload = expectFailure(result, {
        command: 'update',
        code: 'auth_required',
      })
      assert.equal(payload.error.details?.user_code, 'ABCD1234')
      assert.equal(deviceCodeRequests, 1)
    },
  )
})

test('update --json with invalid token returns token_invalid without pending auth', async () => {
  const configHome = await mkdtemp(join(tmpdir(), 'artifactshare-update-auth-'))
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-update-file-'))
  const file = join(root, 'index.html')
  await writeFile(file, '<html></html>')
  let deviceCodeRequests = 0

  await withServer(
    (request, response) => {
      if (request.url === '/api/auth/device/code') {
        deviceCodeRequests += 1
        mockDeviceCode(response)
        return
      }
      response.statusCode = 401
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ error: 'Unauthorized' }))
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'update',
          'abc123def4',
          file,
          '--expected-version',
          'ver122',
          '--base-url',
          baseUrl,
          '--json',
        ],
        {
          ...deviceAuthEnv,
          ARTIFACTSHARE_CONFIG_HOME: configHome,
          ARTIFACTSHARE_TOKEN: 'bad-token',
        },
      )
      expectFailure(result, { command: 'update', code: 'token_invalid' })
      assert.equal(deviceCodeRequests, 0)
    },
  )
})

test('update --json with expired profile token returns pending device auth', async () => {
  const configHome = await mkdtemp(
    join(tmpdir(), 'artifactshare-update-profile-auth-'),
  )
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-update-file-'))
  const file = join(root, 'index.html')
  await writeFile(file, '<html></html>')
  let deviceCodeRequests = 0

  await withServer(
    (request, response) => {
      if (request.url === '/api/auth/device/code') {
        deviceCodeRequests += 1
        mockDeviceCode(response)
        return
      }
      response.statusCode = 401
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ error: 'Unauthorized' }))
    },
    async (baseUrl) => {
      await writeFile(
        join(configHome, 'tokens.json'),
        `${JSON.stringify({ [`${baseUrl}:expired`]: 'expired-token' })}\n`,
      )

      const result = await runAsync(
        [
          'update',
          'abc123def4',
          file,
          '--profile',
          'expired',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ...deviceAuthEnv, ARTIFACTSHARE_CONFIG_HOME: configHome },
      )
      const payload = expectFailure(result, {
        command: 'update',
        code: 'auth_required',
      })
      assert.equal(payload.error.details?.user_code, 'ABCD1234')
      assert.equal(payload.error.details?.credential_source, 'profile')
      assert.equal(payload.error.details?.profile, 'expired')
      assert.equal(deviceCodeRequests, 1)
    },
  )
})

test('update rejects ambiguous target input before auth checks', () => {
  const result = run(['update', 'Weekly report', 'sample.html', '--json'], {
    ARTIFACTSHARE_TOKEN: '',
  })

  const payload = expectFailure(result, {
    command: 'update',
    code: 'target_not_found',
  })
  assert.match(payload.error.hint, /resolve/)
})

test('update accepts share URLs as artifact targets', () => {
  const result = run(
    [
      'update',
      'https://artifactshare.com/a/abc123def4',
      'missing.html',
      '--json',
    ],
    { ARTIFACTSHARE_TOKEN: 'test-token' },
  )

  const payload = expectFailure(result, {
    command: 'update',
    code: 'validation_failed',
  })
  assert.match(payload.error.message, /Path was not found/)
})

test('update accepts sandbox URLs as artifact targets', () => {
  const result = run(
    [
      'update',
      'https://abc123def4.sandbox.artifactshare.com/index.html?t=token',
      'missing.html',
      '--json',
    ],
    { ARTIFACTSHARE_TOKEN: 'test-token' },
  )

  const payload = expectFailure(result, {
    command: 'update',
    code: 'validation_failed',
  })
  assert.match(payload.error.message, /Path was not found/)
})

test.each([
  'https://abc123def4.artifactshare.link/',
  'https://abc123def4--v-7631.artifactshare.link/index.html',
])('update accepts link-domain URL %s as an artifact target', (target) => {
  const result = run(['update', target, 'missing.html', '--json'], {
    ARTIFACTSHARE_TOKEN: 'test-token',
  })

  const payload = expectFailure(result, {
    command: 'update',
    code: 'validation_failed',
  })
  assert.match(payload.error.message, /Path was not found/)
})

test('update --json maps a successful version response', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-cli-'))
  const file = join(root, 'index.html')
  await writeFile(file, '<html></html>')
  const requests: Array<{
    method: string | undefined
    url: string | undefined
  }> = []

  await withServer(
    (request, response) => {
      requests.push({ method: request.method, url: request.url })
      request.resume()
      request.on('end', () => {
        response.setHeader('content-type', 'application/json')
        response.end(
          JSON.stringify({
            id: 'abc123def4',
            versionId: 'ver123',
            number: 3,
            label: null,
            shareUrl: 'http://127.0.0.1/a/abc123def4',
          }),
        )
      })
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'update',
          'abc123def4',
          file,
          '--expected-version',
          'ver122',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'update')
      assert.equal(payload.data.artifact.id, 'abc123def4')
      assert.equal(payload.data.artifact.kind, 'html_page')
      assert.equal(payload.data.version.id, 'ver123')
      assert.equal(payload.data.version.label, null)
      assert.equal(payload.data.version.number, 3)
      assert.equal(payload.data.result.updated, true)
    },
  )

  assert.deepEqual(requests, [
    {
      method: 'POST',
      url: '/api/shareables/abc123def4/versions?expected_version=ver122',
    },
  ])
})

test('update --json keeps copy-forbidden as artifact_kind_mismatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-cli-'))
  const file = join(root, 'index.html')
  await writeFile(file, '<html></html>')

  await withServer(
    (request, response) => {
      if (request.url === '/api/shareables/abc123def4/versions') {
        request.resume()
        request.on('end', () => {
          writeJson(response, { error: { code: 'copy-forbidden' } }, 403)
        })
        return
      }
      response.statusCode = 404
      response.end()
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['update', 'abc123def4', file, '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      expectFailure(result, {
        command: 'update',
        code: 'artifact_kind_mismatch',
      })
    },
  )
})

test('update --json rejects malformed success responses', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-cli-'))
  const file = join(root, 'index.html')
  await writeFile(file, '<html></html>')

  await withServer(
    (request, response) => {
      request.resume()
      request.on('end', () => {
        response.setHeader('content-type', 'application/json')
        response.end(
          JSON.stringify({
            id: 'abc123def4',
            shareUrl: 'http://127.0.0.1/a/abc123def4',
          }),
        )
      })
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['update', 'abc123def4', file, '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectFailure(result, {
        command: 'update',
        code: 'service_error',
      })
      assert.match(payload.error.message, /version id/)
    },
  )
})

test('update prefers sandbox host artifact id over sandbox path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-cli-'))
  const file = join(root, 'index.html')
  await writeFile(file, '<html></html>')
  const requests: Array<{
    method: string | undefined
    url: string | undefined
  }> = []

  await withServer(
    (request, response) => {
      requests.push({ method: request.method, url: request.url })
      request.resume()
      request.on('end', () => {
        response.setHeader('content-type', 'application/json')
        response.end(
          JSON.stringify({
            id: 'abc123def4',
            versionId: 'ver123',
            shareUrl: 'http://127.0.0.1/a/abc123def4',
          }),
        )
      })
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'update',
          'https://abc123def4.sandbox.artifactshare.com/a/dashboard?t=token',
          file,
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'update')
      assert.equal(payload.data.artifact.id, 'abc123def4')
    },
  )

  assert.deepEqual(requests, [
    { method: 'POST', url: '/api/shareables/abc123def4/versions' },
  ])
})

test('update rejects unsupported options', () => {
  for (const [flag, value] of [
    ['--visibility', 'workspace'],
    ['--grant-email', 'person@example.com'],
    ['--project-id', 'proj_123'],
    ['--home'],
    ['--key', 'stable-key'],
    ['--ttl', '1h'],
  ] as Array<[string, string?]>) {
    const result = run(
      [
        'update',
        'abc123def4',
        'sample.html',
        flag,
        ...(value ? [value] : []),
        '--json',
      ],
      { ARTIFACTSHARE_TOKEN: 'test-token' },
    )

    const payload = expectFailure(result, {
      command: 'update',
      code: 'unknown_option',
    })
    assert.match(payload.error.message, new RegExp(flag))
  }
})

test('update reuses directory validation for symlinked files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-cli-'))
  const target = join(root, 'shared.js')
  await writeFile(target, 'console.log("shared")')
  await writeFile(join(root, 'index.html'), '<script src="/app.js"></script>')
  await symlink(target, join(root, 'app.js'))

  const result = run(['update', 'abc123def4', root, '--json'], {
    ARTIFACTSHARE_TOKEN: 'test-token',
  })

  const payload = expectFailure(result, {
    command: 'update',
    code: 'validation_failed',
  })
  assert.match(payload.error.message, /symbolic link/)
})

test('update --json explains the expected-version-required rejection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'artifactshare-update-file-'))
  const configHome = await mkdtemp(join(tmpdir(), 'artifactshare-update-auth-'))
  const file = join(root, 'index.html')
  await writeFile(file, '<html></html>')
  await withServer(
    (request, response) => {
      assert.equal(request.method, 'POST')
      assert.equal(request.url, '/api/shareables/abc123def4/versions')
      request.resume()
      request.on('end', () => {
        writeJson(
          response,
          {
            error: {
              code: 'expected-version-required',
              message: 'Agent updates require the current version id.',
            },
          },
          400,
        )
      })
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['update', 'abc123def4', file, '--base-url', baseUrl, '--json'],
        {
          ...deviceAuthEnv,
          ARTIFACTSHARE_CONFIG_HOME: configHome,
          ARTIFACTSHARE_TOKEN: 'test-token',
        },
      )
      const payload = expectFailure(result, {
        command: 'update',
        code: 'expected_version_required',
      })
      assert.equal(
        payload.error.message,
        'Agent updates require the current version id.',
      )
      assert.match(payload.error.hint, /--expected-version/)
      assert.match(payload.error.hint, /data.version.id/)
      assert.equal(payload.error.agent_recoverable, true)
      assert.equal(payload.error.requires_human, false)
      assert.deepEqual(payload.error.recovery, { kind: 'change_input' })
    },
  )
})

test('invalid labels fail locally before authentication and path lookup', async () => {
  const configHome = await mkdtemp(
    join(tmpdir(), 'artifactshare-update-label-'),
  )
  for (const flags of [
    ['--label'],
    ['--label', ''],
    ['--label='],
    ['--label', '   '],
    ['--label', 'x'.repeat(81)],
    ['--label', 'bad\nlabel'],
    ['--label', '\u200d'],
    ['--label', '\ufe0f'],
  ]) {
    expectFailure(
      run(['update', 'abc123def4', 'missing.html', ...flags, '--json'], {
        ...deviceAuthEnv,
        ARTIFACTSHARE_CONFIG_HOME: configHome,
      }),
      { command: 'update', code: 'validation_failed' },
    )
  }
})

test('repeated labels fail before authentication and path lookup', async () => {
  const configHome = await mkdtemp(
    join(tmpdir(), 'artifactshare-update-label-'),
  )
  for (const flags of [
    ['--label', 'one', '--label', 'two'],
    ['--label=one', '--label=two'],
    ['--label', 'one', '--label=two'],
  ]) {
    const payload = expectFailure(
      run(['update', 'abc123def4', 'missing.html', ...flags, '--json'], {
        ...deviceAuthEnv,
        ARTIFACTSHARE_CONFIG_HOME: configHome,
      }),
      { command: 'update', code: 'validation_failed' },
    )
    assert.equal(payload.error.message, 'Invalid version label.')
    assert.equal(payload.error.hint, 'Pass --label once.')
  }
})

for (const kind of ['html', 'md', 'directory']) {
  for (const responseLabel of [
    '-Café & 日本語',
    'Stored label',
    null,
    undefined,
  ]) {
    test(`update transports normalized labels for ${kind} with response label ${responseLabel}`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'artifactshare-update-label-'))
      const file = join(root, kind === 'md' ? 'index.md' : 'index.html')
      await writeFile(file, kind === 'md' ? '# Report' : '<h1>Report</h1>')
      const requests: string[] = []
      await withServer(
        (request, response) => {
          requests.push(request.url ?? '')
          request.resume()
          writeJson(response, {
            id: 'abc123def4',
            versionId: 'v1',
            ...(responseLabel !== undefined ? { number: 2 } : {}),
            ...(responseLabel !== undefined ? { label: responseLabel } : {}),
            shareUrl: 'https://artifactshare.test/a/abc123def4',
          })
        },
        async (baseUrl) => {
          const result = await runAsync(
            [
              'update',
              'abc123def4',
              kind === 'directory' ? root : file,
              '--label',
              '-Cafe\u0301 & 日本語 ',
              '--token',
              'test-token',
              '--base-url',
              baseUrl,
              '--json',
            ],
            deviceAuthEnv,
          )
          const payload = expectSuccess(result, 'update')
          assert.equal(payload.data.version.id, 'v1')
          assert.equal(
            payload.data.version.number,
            responseLabel !== undefined ? 2 : undefined,
          )
          assert.equal(
            Object.hasOwn(payload.data.version, 'number'),
            responseLabel !== undefined,
          )
          assert.equal(
            payload.data.version.label,
            responseLabel === undefined ? '-Café & 日本語' : responseLabel,
          )
        },
      )
      assert.equal(requests.length, 1)
      const url = new URL(requests[0]!, 'https://artifactshare.test')
      assert.equal(url.searchParams.get('label'), '-Café & 日本語')
      assert.equal(
        url.searchParams.get('artifact_kind'),
        kind === 'directory' ? 'static_site' : null,
      )
    })
  }
}

test('update rejects version numbers before authentication or file handling', () => {
  for (const value of ['0', '2', '002']) {
    for (const option of [
      ['--expected-version', value],
      [`--expected-version=${value}`],
      ['--expectedVersion', value],
    ]) {
      const result = run(
        ['update', 'abc123def4', 'missing.md', ...option, '--json'],
        { ARTIFACTSHARE_TOKEN: '' },
      )
      const { error } = expectFailure(result, {
        command: 'update',
        code: 'invalid_expected_version',
      })
      assert.match(error.hint, /data.version.id/)
      assert.match(error.hint, /artifacts get <target> --json/)
      assert.match(error.hint, /data.version_id/)
      assert.equal(error.agent_recoverable, true)
      assert.equal(error.requires_human, false)
      assert.equal(error.recovery.kind, 'change_input')
    }
  }
})

test('direct update runner rejects numeric version ids before file work', async () => {
  const previousExitCode = process.exitCode
  let output = ''
  const stderr = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk) => {
      output += String(chunk)
      return true
    })
  try {
    await runUpdate(
      {
        command: 'update',
        options: { expectedVersion: '002' },
        positionals: ['abc123def4', 'missing.md'],
      },
      { json: true },
    )
    assert.equal(process.exitCode, 1)
    assert.equal(JSON.parse(output).error.code, 'invalid_expected_version')
  } finally {
    stderr.mockRestore()
    process.exitCode = previousExitCode
  }
})
