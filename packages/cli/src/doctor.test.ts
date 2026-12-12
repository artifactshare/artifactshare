import assert from 'node:assert/strict'
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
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

test('whoami --base-url with empty inline value fails with validation_failed', () => {
  const result = run(['whoami', '--base-url=', '--json'], {
    ARTIFACTSHARE_TOKEN: 'test-token',
  })

  expectFailure(result, { command: 'whoami', code: 'validation_failed' })
})

test('doctor rejects share-only flags before inspecting the environment', () => {
  const result = run(['doctor', '--project-id', 'proj_123', '--json'], {
    ARTIFACTSHARE_TOKEN: 'test-token',
  })

  expectFailure(result, { command: 'doctor', code: 'unknown_option' })
})

test('doctor --json reports missing destination without failing', () => {
  const result = run(['doctor', '--json'], { ARTIFACTSHARE_TOKEN: '' })

  const payload = expectSuccess(result, 'doctor')
  assert.equal(payload.data.destination.ok, true)
  assert.equal(payload.data.auth.token_present, false)
  assert.equal(payload.data.auth.credential_source, 'none')
  assert.equal(payload.data.auth.code, 'auth_required')
  assert.equal(payload.data.next_command, 'npx --yes @artifactshare/cli login')
  assert.deepEqual(payload.data.token_store, {
    config_home: join(tmpdir(), 'artifactshare-cli-test-config-missing'),
    native_store: 'none',
    plaintext_credentials: 0,
    plaintext_protection: 'mode_0600',
  })
  assert.deepEqual(payload.data.auth.recovery, {
    login_command: 'npx --yes @artifactshare/cli login',
    agent_login_command: 'npx --yes @artifactshare/cli login --preset agent',
    token_url: 'https://artifactshare.com/settings/tokens',
    env_var: 'ARTIFACTSHARE_TOKEN',
    token_option: '--token',
  })
})

test('doctor counts plaintext credentials instead of treating an empty file as a store', async () => {
  const configHome = await mkdtemp(
    join(tmpdir(), 'artifactshare-doctor-token-store-'),
  )
  try {
    await writeFile(join(configHome, 'tokens.json'), '{}\n', { mode: 0o600 })
    const empty = expectSuccess(
      run(['doctor', '--json'], {
        ARTIFACTSHARE_CONFIG_HOME: configHome,
        ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
        ARTIFACTSHARE_TOKEN: '',
      }),
      'doctor',
    )
    assert.equal(empty.data.token_store.native_store, 'none')
    assert.equal(empty.data.token_store.plaintext_credentials, 0)

    await writeFile(
      join(configHome, 'tokens.json'),
      `${JSON.stringify({ account: 'credential' })}\n`,
      { mode: 0o600 },
    )
    const configured = expectSuccess(
      run(['doctor', '--json'], {
        ARTIFACTSHARE_CONFIG_HOME: configHome,
        ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
        ARTIFACTSHARE_TOKEN: '',
      }),
      'doctor',
    )
    assert.equal(configured.data.token_store.plaintext_credentials, 1)
  } finally {
    await rm(configHome, { recursive: true })
  }
})

test('doctor --json reports a selected profile without reading a token', () => {
  const result = run(['doctor', '--profile', 'client-a', '--json'], {
    ARTIFACTSHARE_TOKEN: '',
    ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
  })

  const payload = expectSuccess(result, 'doctor')
  assert.equal(payload.data.auth.token_present, false)
  assert.equal(payload.data.auth.credential_source, 'profile')
  assert.equal(payload.data.auth.profile, 'client-a')
  assert.equal(payload.data.auth.code, 'auth_required')
  assert.equal(
    payload.data.next_command,
    'npx --yes @artifactshare/cli login --profile client-a',
  )
  assert.deepEqual(payload.data.auth.recovery, {
    login_command: 'npx --yes @artifactshare/cli login --profile client-a',
    agent_login_command:
      'npx --yes @artifactshare/cli login --profile client-a --preset agent',
    token_url: 'https://artifactshare.com/settings/tokens',
    env_var: 'ARTIFACTSHARE_TOKEN',
    token_option: '--token',
  })
})

test('doctor next_command is null when all checks pass', async () => {
  await withServer(
    (_request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          auth: { ok: true },
          user: { email: 'person@example.com' },
          upload: { ok: true },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['doctor', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'doctor')
      assert.equal(payload.data.auth.ok, true)
      assert.equal(payload.data.upload.ok, true)
      assert.equal(payload.data.next_command, null)
    },
  )
})

test.each([
  { approved: undefined, publishable: undefined },
  { approved: ['prj-agent'], publishable: undefined },
  { approved: ['prj-agent', 'prj-old'], publishable: undefined },
  { approved: ['prj-agent', 'prj-old'], publishable: ['prj-agent', 'prj-old'] },
  {
    approved: ['prj-agent', 'prj-old'],
    publishable: ['prj-agent'],
    reason: 'archived',
  },
  {
    approved: ['prj-agent', 'prj-old'],
    publishable: ['prj-agent'],
    reason: 'grant removed',
  },
])(
  'doctor checks approved bot destinations with live placement and legacy fallback: %j',
  async ({ approved, publishable }) => {
    const workDir = await mkdtemp(join(tmpdir(), 'artifactshare-doctor-scope-'))
    const configHome = await mkdtemp(
      join(tmpdir(), 'artifactshare-doctor-home-'),
    )
    await mkdir(join(workDir, '.artifactshare'))
    await writeFile(
      join(workDir, '.artifactshare/config.local.json'),
      JSON.stringify({ default_project_id: 'prj-old' }),
    )

    try {
      await withServer(
        (_request, response) => {
          response.setHeader('content-type', 'application/json')
          response.end(
            JSON.stringify({
              auth: {
                ok: true,
                authority: {
                  preset: 'agent',
                  project_id: 'prj-agent',
                  approved_project_ids: approved,
                  publishable_project_ids: publishable,
                },
              },
              user: { email: 'person@example.com' },
              upload: { ok: true },
            }),
          )
        },
        async (baseUrl) => {
          await writeFile(
            join(configHome, 'config.json'),
            JSON.stringify({
              profiles: {
                agent: { base_url: baseUrl, preset: 'agent' },
              },
            }),
          )
          await writeFile(
            join(configHome, 'tokens.json'),
            JSON.stringify({
              [`${baseUrl}:agent`]: JSON.stringify({
                kind: 'api_token',
                token: 'test-token',
              }),
            }),
          )

          const result = await runAsync(
            [
              'doctor',
              '--profile',
              'agent',
              '--allow-plaintext-token-store',
              '--json',
            ],
            {
              ARTIFACTSHARE_CONFIG_HOME: configHome,
              ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
            },
            { cwd: workDir },
          )
          const payload = expectSuccess(result, 'doctor')
          if (
            approved?.includes('prj-old') &&
            publishable &&
            !publishable.includes('prj-old')
          ) {
            assert.equal(payload.data.auth.ok, true)
            assert.deepEqual(
              payload.data.auth.authority.approved_project_ids,
              approved,
            )
            assert.deepEqual(
              payload.data.auth.authority.publishable_project_ids,
              publishable,
            )
            assert.equal(payload.data.destination.ok, false)
            assert.equal(
              payload.data.destination.code,
              'agent_destination_unavailable',
            )
            assert.equal(payload.data.upload.ok, false)
            return
          }
          if (approved?.includes('prj-old')) {
            assert.equal(payload.data.destination.code, undefined)
            assert.deepEqual(
              payload.data.auth.authority.approved_project_ids,
              approved,
            )
            assert.equal(payload.data.destination.project_id, 'prj-old')
            return
          }
          assert.equal(
            payload.data.destination.code,
            'agent_scope_mismatch',
            JSON.stringify(payload.data),
          )
          assert.equal(payload.data.destination.project_id, 'prj-old')
          assert.equal(
            payload.data.destination.approved_project_id,
            'prj-agent',
          )
          assert.equal(
            payload.data.next_command,
            'npx --yes @artifactshare/cli init --profile agent --project-id prj-agent --json',
          )
        },
      )
    } finally {
      await rm(workDir, { recursive: true, force: true })
      await rm(configHome, { recursive: true, force: true })
    }
  },
)

test('doctor reports blocked upload without a next_command', async () => {
  await withServer(
    (_request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          auth: { ok: true },
          user: { email: 'person@example.com' },
          upload: { ok: false, code: 'self-upload-disabled' },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['doctor', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'doctor')
      assert.equal(payload.data.upload.ok, false)
      assert.equal(payload.data.upload.code, 'self-upload-disabled')
      assert.equal(payload.data.next_command, null)
    },
  )
})

test('doctor next_command points at login for token_store_unsafe', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'artifactshare-cli-doctor-'))
  await mkdir(join(workDir, '.artifactshare'))
  await writeFile(
    join(workDir, '.artifactshare/config.json'),
    JSON.stringify({ token: 'oops' }),
  )

  const result = run(
    ['doctor', '--json'],
    {
      ARTIFACTSHARE_TOKEN: '',
      ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
    },
    { cwd: workDir },
  )

  const payload = expectSuccess(result, 'doctor')
  assert.equal(payload.data.config.project.code, 'token_store_unsafe')
  assert.equal(payload.data.next_command, 'npx --yes @artifactshare/cli login')
})

test('doctor reports outdated managed skills with update commands', async () => {
  const workDir = await mkdtemp(
    join(tmpdir(), 'artifactshare-cli-doctor-work-'),
  )
  const homeDir = await mkdtemp(
    join(tmpdir(), 'artifactshare-cli-doctor-home-'),
  )
  const env = {
    HOME: homeDir,
    ARTIFACTSHARE_TOKEN: '',
    ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
  }
  try {
    expectSuccess(
      run(['ai-tools', 'install', '--tool', 'codex', '--json'], env, {
        cwd: workDir,
      }),
      'ai-tools install',
    )
    const skillPath = join(
      workDir,
      '.agents',
      'skills',
      'artifactshare',
      'SKILL.md',
    )
    const installed = await readFile(skillPath, 'utf8')
    await rm(join(skillPath, '..', 'references'), {
      recursive: true,
      force: true,
    })
    await rm(join(skillPath, '..', '.artifactshare-managed.json'))
    await writeFile(skillPath, installed.replace(/version: \d+/, 'version: 0'))

    const payload = expectSuccess(
      run(['doctor', '--json'], env, { cwd: workDir }),
      'doctor',
    )
    assert.equal(payload.data.skills.update_available, true)
    assert.equal(
      payload.data.skills.update_command,
      'npx --yes @artifactshare/cli ai-tools update --json',
    )
    const codexProject = payload.data.skills.targets.find(
      (target: any) => target.tool === 'codex' && target.scope === 'project',
    )
    assert.equal(codexProject.update_available, true)
    assert.equal(codexProject.older_version, true)
    assert.equal(codexProject.ownership_manifest, 'absent')
    assert.equal(
      codexProject.update_command,
      'npx --yes @artifactshare/cli ai-tools update --tool codex --scope project --json',
    )
  } finally {
    await rm(workDir, { recursive: true, force: true })
    await rm(homeDir, { recursive: true, force: true })
  }
})

test('doctor next_command is null when network fails', () => {
  const result = run(['doctor', '--base-url', 'http://127.0.0.1:1', '--json'], {
    ARTIFACTSHARE_TOKEN: 'test-token',
  })

  const payload = expectSuccess(result, 'doctor')
  assert.equal(payload.data.network.ok, false)
  assert.equal(payload.data.next_command, null)
})

test('doctor next_command is null when the API returns 500', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 500
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: { code: 'internal-error', message: 'Server error.' },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['doctor', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'doctor')
      assert.equal(payload.data.auth.ok, false)
      assert.equal(payload.data.auth.code, 'service_error')
      assert.equal(payload.data.next_command, null)
    },
  )
})

test('doctor next_command is null when ARTIFACTSHARE_TOKEN is rejected', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 401
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: { code: 'invalid-token', message: 'Invalid token.' },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['doctor', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'doctor')
      assert.equal(payload.data.auth.ok, false)
      assert.equal(payload.data.auth.code, 'token_invalid')
      assert.equal(payload.data.auth.credential_source, 'env')
      assert.equal(payload.data.next_command, null)
      assert.equal(payload.data.auth.recovery, undefined)
    },
  )
})

test('doctor points at profile login when saved profile token is rejected', async () => {
  const configHome = await mkdtemp(join(tmpdir(), 'artifactshare-doctor-auth-'))

  await withServer(
    (_request, response) => {
      response.statusCode = 401
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: { code: 'invalid-token', message: 'Invalid token.' },
        }),
      )
    },
    async (baseUrl) => {
      await writeFile(
        join(configHome, 'tokens.json'),
        `${JSON.stringify({ [`${baseUrl}:expired`]: 'expired-token' })}\n`,
      )

      const result = await runAsync(
        ['doctor', '--profile', 'expired', '--base-url', baseUrl, '--json'],
        {
          ARTIFACTSHARE_TOKEN: '',
          ARTIFACTSHARE_CONFIG_HOME: configHome,
          ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
        },
      )

      const payload = expectSuccess(result, 'doctor')
      assert.equal(payload.data.auth.ok, false)
      assert.equal(payload.data.auth.code, 'auth_required')
      assert.equal(payload.data.auth.credential_source, 'profile')
      assert.equal(payload.data.auth.profile, 'expired')
      assert.equal(
        payload.data.next_command,
        'npx --yes @artifactshare/cli login --profile expired',
      )
      assert.deepEqual(payload.data.auth.recovery, {
        login_command: 'npx --yes @artifactshare/cli login --profile expired',
        agent_login_command:
          'npx --yes @artifactshare/cli login --profile expired --preset agent',
        token_url: `${baseUrl}/settings/tokens`,
        env_var: 'ARTIFACTSHARE_TOKEN',
        token_option: '--token',
      })
    },
  )
})

test('doctor reports publisher client scope without substituting unrestricted', async () => {
  const authority = {
    preset: 'publisher',
    project_id: null,
    publisher_client_id: 'client1',
    publisher_client_name: 'Employee dashboard',
  }
  await withServer(
    (_request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          auth: { ok: true, authority },
          user: { email: 'owner@example.test' },
          upload: { ok: true },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['doctor', '--base-url', baseUrl, '--json'],
        {
          ARTIFACTSHARE_TOKEN: 'test-token',
          ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
        },
      )
      const payload = expectSuccess(result, 'doctor')
      assert.deepEqual(payload.data.auth.authority, authority)
      assert.equal(payload.data.destination.code, 'publisher_scope')
      assert.match(payload.data.destination.hint, /Employee dashboard/)
    },
  )
})

for (const value of ['custom', '', ' \t ']) {
  test(`doctor reports Claude config ${JSON.stringify(value)}`, async () => {
    const home = await mkdtemp(join(tmpdir(), 'artifactshare-doctor-claude-'))
    try {
      const env = {
        HOME: home,
        CLAUDE_CONFIG_DIR: value,
        ARTIFACTSHARE_TOKEN: '',
      }
      const result = expectSuccess(
        run(['doctor', '--json'], env, { cwd: home }),
      )
      const target = result.data.skills.targets.find(
        (t: any) => t.tool === 'claude' && t.scope === 'user',
      )
      assert.equal(
        target.path,
        value
          ? value.trim()
            ? join(await realpath(home), value, 'skills/artifactshare/SKILL.md')
            : null
          : null,
      )
      assert.equal(target.update_command, null)
      assert.equal(result.data.skills.update_available, false)
      if (!value.trim()) {
        assert.equal(target.available, false)
        assert.equal(target.code, 'validation_failed')
        assert.match(target.hint, /CLAUDE_CONFIG_DIR/)
        assert.equal(target.installed, false)
        assert.equal(target.managed, false)
        assert.equal(target.installed_version, null)
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
}

for (const command of ['whoami', 'doctor']) {
  for (const available of [true, false]) {
    test(`${command} JSON preserves workspace capability ${available}`, async () => {
      await withServer(
        (_request, response) => {
          response.setHeader('content-type', 'application/json')
          response.end(
            JSON.stringify({
              user: { id: 'u1', email: 'user@example.com' },
              workspace: {
                id: 'ws1',
                hosted_domain: null,
                visibility_available: available,
              },
              auth: { kind: 'bearer_or_session', ok: true },
              upload: { ok: true },
            }),
          )
        },
        async (baseUrl) => {
          const result = expectSuccess(
            await runAsync([command, '--base-url', baseUrl, '--json'], {
              ARTIFACTSHARE_TOKEN: 'test-token',
            }),
            command,
          )
          assert.equal(result.data.workspace.visibility_available, available)
          assert.equal(result.data.workspace.hosted_domain, null)
        },
      )
    })
  }
}

const UNIMPORTED_BOT_TOKEN = 'asb_unimportedBotSecret'
const BEARER_SOURCES = [
  {
    source: 'env',
    args: [],
    env: { ARTIFACTSHARE_TOKEN: UNIMPORTED_BOT_TOKEN },
  },
  {
    source: 'token_option',
    args: ['--token', UNIMPORTED_BOT_TOKEN],
    env: { ARTIFACTSHARE_TOKEN: '' },
  },
] as const

for (const command of ['whoami', 'doctor']) {
  for (const { source, args, env } of BEARER_SOURCES) {
    test(`${command} stops before sending an unimported bot token from ${source}`, async () => {
      let requests = 0
      await withServer(
        (_request, response) => {
          requests += 1
          response.setHeader('content-type', 'application/json')
          response.end(
            JSON.stringify({
              user: { id: 'u1', email: 'user@example.com' },
              workspace: {
                id: 'ws1',
                hosted_domain: null,
                visibility_available: false,
              },
              auth: { kind: 'bearer_or_session', ok: true },
              upload: { ok: true },
            }),
          )
        },
        async (baseUrl) => {
          const refused = await runAsync(
            [command, '--base-url', baseUrl, ...args, '--json'],
            env,
          )
          const payload = expectFailure(refused, {
            command,
            code: 'bot_token_not_imported',
          })
          assert.equal(requests, 0)
          assert.doesNotMatch(refused.stderr, /unimportedBotSecret/)
          assert.equal(payload.error.requires_human, false)
          assert.equal(payload.error.details.credential_source, source)
          assert.match(
            payload.error.recovery.command,
            /^printf '%s' "\$\w+" \| npx --yes @artifactshare\/cli profiles import-token --profile bot$/,
          )

          expectSuccess(
            await runAsync([command, '--base-url', baseUrl, '--json'], {
              ARTIFACTSHARE_TOKEN: 'ast_ordinaryApiToken',
            }),
            command,
          )
          assert.equal(requests, 1)
        },
      )
    })
  }
}
