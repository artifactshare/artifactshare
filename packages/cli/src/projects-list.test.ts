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

let workDir: string

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'artifactshare-cli-work-'))
})

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true })
})

test('projects list --json fails with auth_required before network checks', () => {
  const result = run(['projects', 'list', '--json'], {
    ARTIFACTSHARE_TOKEN: '',
    ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
  })

  expectFailure(result, { command: 'projects list', code: 'auth_required' })
})

test("projects list --json passes through each project's default skill when the server sends one", async () => {
  await withServer(
    (_request, response) => {
      response.setHeader('content-type', 'application/json')
      const project = {
        description: null,
        base_visibility: 'workspace',
        file_count: 0,
        updated_at: null,
      }
      response.end(
        JSON.stringify({
          projects: [
            {
              ...project,
              id: 'prj1',
              name: 'Reports',
              default_skill: { id: 'skl1234567', name: 'weekly-report' },
            },
            { ...project, id: 'prj2', name: 'Notes', default_skill: null },
            { ...project, id: 'prj3', name: 'Archive' },
          ],
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['projects', 'list', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
        { cwd: workDir },
      )

      const payload = expectSuccess(result, 'projects list')
      assert.deepEqual(
        payload.data.projects.map(
          (project: { id: string; default_skill?: unknown }) => [
            project.id,
            project.default_skill,
          ],
        ),
        [
          ['prj1', { id: 'skl1234567', name: 'weekly-report' }],
          ['prj2', null],
          ['prj3', undefined],
        ],
      )
    },
  )
})

test('projects list --json maps projects and marks the working-directory default', async () => {
  await mkdir(join(workDir, '.artifactshare'))
  await writeFile(
    join(workDir, '.artifactshare/config.json'),
    JSON.stringify({ default_project_id: 'prj2' }),
  )
  const requests: Array<{
    url: string | undefined
    auth: string | undefined
  }> = []

  await withServer(
    (request, response) => {
      requests.push({
        url: request.url,
        auth: request.headers.authorization,
      })
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          projects: [
            {
              id: 'prj1',
              name: 'Launch review',
              description: null,
              base_visibility: 'workspace',
              file_count: 3,
              updated_at: '2026-06-09T00:00:00.000Z',
            },
            {
              id: 'prj2',
              name: 'Weekly reports',
              description: 'Internal',
              base_visibility: 'private',
              file_count: 12,
              updated_at: '2026-06-10T00:00:00.000Z',
            },
          ],
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['projects', 'list', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
        { cwd: workDir },
      )

      const payload = expectSuccess(result, 'projects list')
      assert.equal(payload.data.default_project_id, 'prj2')
      assert.deepEqual(payload.data.projects, [
        {
          id: 'prj1',
          name: 'Launch review',
          description: null,
          base_visibility: 'workspace',
          file_count: 3,
          updated_at: '2026-06-09T00:00:00.000Z',
          is_default: false,
        },
        {
          id: 'prj2',
          name: 'Weekly reports',
          description: 'Internal',
          base_visibility: 'private',
          file_count: 12,
          updated_at: '2026-06-10T00:00:00.000Z',
          is_default: true,
        },
      ])
    },
  )

  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.url, '/api/cli/projects')
  assert.equal(requests[0]?.auth, 'Bearer test-token')
})

test('projects list --json succeeds with no projects', async () => {
  await withServer(
    (_request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ projects: [] }))
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['projects', 'list', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
        { cwd: workDir },
      )

      const payload = expectSuccess(result, 'projects list')
      assert.deepEqual(payload.data, {
        default_project_id: null,
        projects: [],
      })
    },
  )
})

test('projects list works when a value flag precedes the command', async () => {
  await withServer(
    (_request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ projects: [] }))
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['--base-url', baseUrl, 'projects', 'list', '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      expectSuccess(result, 'projects list')
    },
  )
})

test('projects list --json maps API auth failures', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 401
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ error: 'unauthorized' }))
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['projects', 'list', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'bad-token' },
      )

      expectFailure(result, { command: 'projects list' })
    },
  )
})

test('projects create --json posts project input and returns next command', async () => {
  const requests: Array<{
    url: string | undefined
    method: string | undefined
    auth: string | undefined
    body: unknown
  }> = []

  await withServer(
    async (request, response) => {
      requests.push({
        url: request.url,
        method: request.method,
        auth: request.headers.authorization,
        body: JSON.parse(await collectBody(request)),
      })
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          project: {
            id: 'prj_new',
            name: 'Client reports',
            description: 'Weekly',
            base_visibility: 'private',
          },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'projects',
          'create',
          'Client reports',
          '--description',
          'Weekly',
          '--visibility',
          'private',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'projects create')
      assert.deepEqual(payload.data.project, {
        id: 'prj_new',
        name: 'Client reports',
        description: 'Weekly',
        base_visibility: 'private',
      })
      assert.equal(
        payload.data.next_command,
        'npx --yes @artifactshare/cli share <path> --project-id prj_new --json',
      )
    },
  )

  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.url, '/api/cli/projects')
  assert.equal(requests[0]?.method, 'POST')
  assert.equal(requests[0]?.auth, 'Bearer test-token')
  assert.deepEqual(requests[0]?.body, {
    name: 'Client reports',
    description: 'Weekly',
    base_visibility: 'private',
  })
})

test('projects create rejects invalid visibility before network', async () => {
  const result = run(
    ['projects', 'create', 'Client', '--visibility', 'public', '--json'],
    { ARTIFACTSHARE_TOKEN: 'test-token' },
  )

  expectFailure(result, {
    command: 'projects create',
    code: 'validation_failed',
  })
})

test('projects create resolves explicit, then repository, then user visibility', async () => {
  const configHome = await mkdtemp(
    join(tmpdir(), 'artifactshare-project-config-'),
  )
  await mkdir(join(workDir, '.artifactshare'))
  await writeFile(
    join(workDir, '.artifactshare/config.json'),
    JSON.stringify({ default_project_visibility: 'private' }),
  )
  await writeFile(
    join(configHome, 'config.json'),
    JSON.stringify({ default_project_visibility: 'workspace' }),
  )
  const bodies: unknown[] = []

  await withServer(
    async (request, response) => {
      const body = JSON.parse(await collectBody(request))
      bodies.push(body)
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          project: {
            id: 'prj_default',
            name: 'Client reports',
            description: null,
            base_visibility: body.base_visibility,
          },
        }),
      )
    },
    async (baseUrl) => {
      for (const [explicit, expected] of [
        [[], 'private'],
        [['--visibility', 'workspace'], 'workspace'],
      ] as const) {
        const result = await runAsync(
          [
            'projects',
            'create',
            'Client reports',
            ...explicit,
            '--base-url',
            baseUrl,
            '--json',
          ],
          {
            ARTIFACTSHARE_TOKEN: 'test-token',
            ARTIFACTSHARE_CONFIG_HOME: configHome,
          },
          { cwd: workDir },
        )
        const payload = expectSuccess(result, 'projects create')
        assert.equal(payload.data.project.base_visibility, expected)
      }
    },
  )

  assert.deepEqual(bodies, [
    {
      name: 'Client reports',
      description: null,
      base_visibility: 'private',
    },
    {
      name: 'Client reports',
      description: null,
      base_visibility: 'workspace',
    },
  ])
})

test('projects create --json maps project-limit-reached without edit options', async () => {
  const apiMessage =
    "You've reached your plan's project limit (5 projects). Upgrade your plan or archive existing projects. See /settings/billing for upgrade options."

  await withServer(
    (_request, response) => {
      response.statusCode = 403
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: { code: 'project-limit-reached', message: apiMessage },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'projects',
          'create',
          'Sixth project',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectFailure(result, {
        command: 'projects create',
        code: 'project_limit_reached',
      })
      assert.equal(payload.error.message, apiMessage)
      assert.match(payload.error.hint, /archive/i)
      assert.match(payload.error.hint, /upgrade/i)
      assert.equal(payload.error.requires_human, true)
    },
  )
})

test('projects create --json maps higher plan project-limit-reached', async () => {
  const apiMessage =
    "You've reached your plan's project limit (20 projects). Upgrade your plan or archive existing projects. See /settings/billing for upgrade options."

  await withServer(
    (_request, response) => {
      response.statusCode = 403
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: { code: 'project-limit-reached', message: apiMessage },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'projects',
          'create',
          'Twenty-first project',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectFailure(result, {
        command: 'projects create',
        code: 'project_limit_reached',
      })
      assert.equal(payload.error.message, apiMessage)
    },
  )
})

test('projects create maps duplicate active names as agent-recoverable', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 409
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: {
            code: 'project-name-conflict',
            message: 'An active project with this name already exists.',
          },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['projects', 'create', 'Launch', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectFailure(result, {
        command: 'projects create',
        code: 'project_name_conflict',
      })
      assert.equal(payload.error.agent_recoverable, true)
      assert.equal(payload.error.requires_human, false)
    },
  )
})

test('projects edit --json posts partial edits and returns project audience', async () => {
  const requests: Array<{
    url: string | undefined
    method: string | undefined
    auth: string | undefined
    body: unknown
  }> = []

  await withServer(
    async (request, response) => {
      requests.push({
        url: request.url,
        method: request.method,
        auth: request.headers.authorization,
        body: JSON.parse(await collectBody(request)),
      })
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          project: {
            id: 'prj1',
            name: 'Launch review',
            description: null,
            base_visibility: 'private',
            file_count: 3,
            archived: false,
          },
          audience: ['viewer@example.com'],
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'projects',
          'edit',
          'prj1',
          '--name',
          'Launch review',
          '--description',
          '',
          '--visibility',
          'private',
          '--add-email',
          'viewer@example.com',
          '--remove-email',
          'old@example.com',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'projects edit')
      assert.deepEqual(payload.data, {
        project: {
          id: 'prj1',
          name: 'Launch review',
          description: null,
          base_visibility: 'private',
          file_count: 3,
          archived: false,
        },
        audience: ['viewer@example.com'],
      })
    },
  )

  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.url, '/api/cli/projects/prj1')
  assert.equal(requests[0]?.method, 'POST')
  assert.equal(requests[0]?.auth, 'Bearer test-token')
  assert.deepEqual(requests[0]?.body, {
    name: 'Launch review',
    description: '',
    base_visibility: 'private',
    add_emails: ['viewer@example.com'],
    remove_emails: ['old@example.com'],
  })
})

// A project id is a nanoid, whose alphabet includes '-', so about one id in 64
// begins with one and would otherwise be read as an option.
test('projects edit --json edits a project whose id begins with a dash', async () => {
  const dashId = '-_fwUbJLUhvQ8AiXjy_D_'
  const urls: Array<string | undefined> = []

  await withServer(
    (request, response) => {
      urls.push(request.url)
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          project: {
            id: dashId,
            name: 'Launch review',
            description: null,
            base_visibility: 'workspace',
            file_count: 3,
            archived: true,
          },
          audience: [],
        }),
      )
    },
    async (baseUrl) => {
      for (const argv of [
        ['projects', 'edit', dashId, '--archive', '--base-url', baseUrl],
        ['projects', 'edit', '--archive', '--base-url', baseUrl, dashId],
      ]) {
        const result = await runAsync([...argv, '--json'], {
          ARTIFACTSHARE_TOKEN: 'test-token',
        })
        const payload = expectSuccess(result, 'projects edit')
        assert.equal(payload.data.project.id, dashId)
      }
    },
  )

  assert.deepEqual(urls, [
    `/api/cli/projects/${dashId}`,
    `/api/cli/projects/${dashId}`,
  ])
})

test('projects edit --workspace-default-role lets workspace members only view', async () => {
  const bodies: unknown[] = []
  await withServer(
    async (request, response) => {
      bodies.push(JSON.parse(await collectBody(request)))
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          project: {
            id: 'prj1',
            name: 'Launch review',
            description: null,
            base_visibility: 'workspace',
            workspace_default_role: 'viewer',
            file_count: 3,
            archived: false,
          },
          audience: [],
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'projects',
          'edit',
          'prj1',
          '--workspace-default-role',
          'viewer',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectSuccess(result, 'projects edit')
      assert.deepEqual(payload.data, {
        project: {
          id: 'prj1',
          name: 'Launch review',
          description: null,
          base_visibility: 'workspace',
          workspace_default_role: 'viewer',
          file_count: 3,
          archived: false,
        },
        audience: [],
      })
    },
  )

  assert.deepEqual(bodies, [{ workspace_default_role: 'viewer' }])
})

test('projects edit rejects a workspace default role other than viewer or contributor before network', () => {
  const result = run(
    [
      'projects',
      'edit',
      'prj1',
      '--workspace-default-role',
      'manager',
      '--json',
    ],
    { ARTIFACTSHARE_TOKEN: 'test-token' },
  )

  expectFailure(result, {
    command: 'projects edit',
    code: 'validation_failed',
  })
})

test('projects edit rejects conflicting archive flags before network', () => {
  const result = run(
    ['projects', 'edit', 'prj1', '--archive', '--unarchive', '--json'],
    { ARTIFACTSHARE_TOKEN: 'test-token' },
  )

  expectFailure(result, {
    command: 'projects edit',
    code: 'validation_failed',
  })
})

test('projects edit maps archived project failures', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 409
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: { code: 'project-archived', message: 'Project is archived.' },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'projects',
          'edit',
          'prj1',
          '--name',
          'Nope',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      expectFailure(result, {
        command: 'projects edit',
        code: 'project_archived',
      })
    },
  )
})

test('projects edit maps duplicate active names as agent-recoverable', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 409
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: {
            code: 'project-name-conflict',
            message: 'An active project with this name already exists.',
          },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'projects',
          'edit',
          'prj1',
          '--name',
          'Launch',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      const payload = expectFailure(result, {
        command: 'projects edit',
        code: 'project_name_conflict',
      })
      assert.equal(payload.error.agent_recoverable, true)
      assert.equal(payload.error.requires_human, false)
    },
  )
})

test('projects edit maps missing projects to target_not_found', async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 404
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          error: { code: 'not-found', message: 'Project not found.' },
        }),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        [
          'projects',
          'edit',
          'missing',
          '--archive',
          '--base-url',
          baseUrl,
          '--json',
        ],
        { ARTIFACTSHARE_TOKEN: 'test-token' },
      )

      expectFailure(result, {
        command: 'projects edit',
        code: 'target_not_found',
      })
    },
  )
})

test('listed secondary bot destination is accepted by doctor using the existing session', async () => {
  const projects = ['a', 'b'].map((id) => ({
    id,
    name: id.toUpperCase(),
    description: null,
    base_visibility: 'restricted',
    file_count: null,
    updated_at: null,
  }))
  await mkdir(join(workDir, '.artifactshare'))
  await writeFile(
    join(workDir, '.artifactshare/config.local.json'),
    JSON.stringify({ default_project_id: 'b' }),
  )
  await withServer(
    (request, response) => {
      response.setHeader('content-type', 'application/json')
      assert.equal(request.headers.authorization, 'Bearer existing-session')
      response.end(
        JSON.stringify(
          request.url?.startsWith('/api/cli/doctor')
            ? {
                auth: {
                  ok: true,
                  authority: {
                    preset: 'agent',
                    project_id: 'a',
                    approved_project_ids: ['a', 'b'],
                  },
                },
                upload: { ok: true },
              }
            : { projects },
        ),
      )
    },
    async (baseUrl) => {
      const result = await runAsync(
        ['projects', 'list', '--base-url', baseUrl, '--json'],
        { ARTIFACTSHARE_TOKEN: 'existing-session' },
        { cwd: workDir },
      )
      const diagnosis = expectSuccess(
        await runAsync(
          ['doctor', '--base-url', baseUrl, '--json'],
          { ARTIFACTSHARE_TOKEN: 'existing-session' },
          { cwd: workDir },
        ),
        'doctor',
      )
      assert.equal(diagnosis.data.destination.project_id, 'b')
      assert.equal(diagnosis.data.destination.code, undefined)
      assert.deepEqual(diagnosis.data.auth.authority.approved_project_ids, [
        'a',
        'b',
      ])
      const payload = expectSuccess(result, 'projects list')
      assert.deepEqual(
        payload.data.projects.map(
          ({ is_default, ...project }: { is_default: boolean; id: string }) =>
            project,
        ),
        projects,
      )
    },
  )
})
