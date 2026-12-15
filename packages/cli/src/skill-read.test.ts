import assert from 'node:assert/strict'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { skillFolderSha256 } from '@artifactshare/contract'
import { afterEach, beforeEach, test } from 'vitest'
import {
  collectBody,
  expectFailure,
  expectSuccess,
  pathExists,
  runAsync,
  sha256Base64Url,
  withServer,
} from './test/helpers.js'

const FILES: Record<string, string> = {
  '/SKILL.md':
    '---\nname: weekly-report\ndescription: Writes the weekly report.\n---\n# Weekly report\n',
  '/references/format.md': '# Format\n',
  '/scripts/count_words.py': 'print(1)\n',
  '/scripts/fetch_rates.py': 'print(2)\n',
}
const SCRIPTS = new Set(['/scripts/count_words.py', '/scripts/fetch_rates.py'])

let configHome: string

beforeEach(async () => {
  configHome = await mkdtemp(join(tmpdir(), 'artifactshare-cli-skill-read-'))
})

afterEach(async () => {
  await rm(configHome, { recursive: true, force: true })
})

async function skillBody() {
  const files = Object.entries(FILES).map(([path, content]) => ({
    path,
    sha256: sha256Base64Url(content),
    size: Buffer.byteLength(content),
    ...(SCRIPTS.has(path) ? { executable: true as const } : {}),
  }))
  return {
    id: 'skl1234567',
    name: 'weekly-report',
    description: 'Writes the weekly report.',
    url: 'https://artifactshare.test/skills/skl1234567',
    version: {
      id: 'ver_2',
      number: 2,
      folder_sha256: await skillFolderSha256(files),
      source_url: null,
    },
    skill_md: FILES['/SKILL.md']!,
    scripts_approved: true,
    files,
  }
}

type Served = { method: string; url: string; body: string }
type SkillBody = Awaited<ReturnType<typeof skillBody>>

function skillServer(
  served: Served[],
  overrides: {
    defaultSkill?: Record<string, unknown>
    skill?: (body: SkillBody) => SkillBody
    file?: (path: string) => { status: number; body: string } | undefined
  } = {},
) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url!, 'http://localhost')
    served.push({
      method: request.method!,
      url: request.url!,
      body: await collectBody(request),
    })
    const json = (status: number, body: unknown) => {
      response.statusCode = status
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(body))
    }
    if (url.pathname === '/api/cli/projects')
      return json(200, {
        projects: [
          {
            id: 'prj1',
            name: 'Reports',
            description: null,
            base_visibility: 'workspace',
            file_count: 0,
            updated_at: null,
          },
        ],
      })
    if (url.pathname === '/api/cli/skills/default') {
      if (request.method === 'PUT') {
        const body = JSON.parse(served.at(-1)!.body) as {
          project_id?: string
          skill_id: string | null
        }
        return json(200, {
          project_id: body.project_id ?? null,
          skill: body.skill_id
            ? { id: body.skill_id, name: 'weekly-report' }
            : null,
        })
      }
      return json(200, overrides.defaultSkill ?? { source: null, skill: null })
    }
    const file = /^\/api\/cli\/skills\/skl1234567\/files\/(.+)$/u.exec(
      url.pathname,
    )
    if (file) {
      const path = `/${decodeURIComponent(file[1]!)}`
      const override = overrides.file?.(path)
      if (override) {
        response.statusCode = override.status
        return response.end(override.body)
      }
      const content = FILES[path]
      if (content === undefined)
        return json(404, {
          error: { code: 'skill-file-not-found', message: 'No such file.' },
        })
      response.setHeader('content-type', 'text/plain')
      return response.end(content)
    }
    if (url.pathname === '/api/cli/skills/skl1234567') {
      const body = await skillBody()
      return json(200, overrides.skill?.(body) ?? body)
    }
    return json(404, { error: { code: 'not-found', message: 'Not found.' } })
  }
}

const env = () => ({
  ARTIFACTSHARE_TOKEN: 'test-token',
  ARTIFACTSHARE_CONFIG_HOME: configHome,
})

test('skill get --project reads the default skill of a project found by name', async () => {
  const served: Served[] = []
  await withServer(
    skillServer(served, {
      defaultSkill: {
        source: 'project',
        skill: { id: 'skl1234567', name: 'weekly-report' },
      },
    }),
    async (baseUrl) => {
      const result = await runAsync(
        [
          'skill',
          'get',
          '--project',
          'Reports',
          '--base-url',
          baseUrl,
          '--json',
        ],
        env(),
      )
      const payload = expectSuccess(result, 'skill get')
      assert.deepEqual(payload.data, {
        source: 'project',
        project_id: 'prj1',
        skill_id: 'skl1234567',
        skill: await skillBody(),
      })
    },
  )
  assert.deepEqual(
    served.map((request) => `${request.method} ${request.url}`),
    [
      'GET /api/cli/projects',
      'GET /api/cli/skills/default?workspace_default=1&project_id=prj1',
      'GET /api/cli/skills/skl1234567?choice=default',
    ],
  )
})

test('skill get --name, --artifact, and --none ask the server to choose, and a named skill is read as chosen', async () => {
  const cases = [
    {
      args: ['--name', '週報'],
      answer: {
        source: 'requested',
        skill: { id: 'skl1234567', name: 'weekly-report' },
      },
      urls: [
        '/api/cli/skills/default?workspace_default=1&name=%E9%80%B1%E5%A0%B1',
        '/api/cli/skills/skl1234567?choice=chosen',
      ],
    },
    {
      args: ['--artifact', 'doc1234567'],
      answer: {
        source: 'artifact',
        skill: { id: 'skl1234567', name: 'weekly-report' },
      },
      urls: [
        '/api/cli/skills/default?workspace_default=1&artifact_id=doc1234567',
        '/api/cli/skills/skl1234567?choice=default',
      ],
    },
    {
      args: ['--none'],
      answer: { source: null, skill: null },
      urls: ['/api/cli/skills/default?workspace_default=1&none=1'],
    },
  ] as const
  for (const { args, answer, urls } of cases) {
    const served: Served[] = []
    await withServer(
      skillServer(served, { defaultSkill: answer }),
      async (baseUrl) => {
        const result = await runAsync(
          ['skill', 'get', ...args, '--base-url', baseUrl, '--json'],
          env(),
        )
        const payload = expectSuccess(result, 'skill get')
        assert.equal(payload.data.source, answer.source)
        assert.equal(payload.data.project_id, null)
      },
    )
    assert.deepEqual(
      served.map((request) => request.url),
      urls,
    )
  }
})

test('skill get --name passes on that the name matched several skills', async () => {
  const served: Served[] = []
  const candidates = [
    {
      id: 'skl1234567',
      name: 'weekly-report',
      title: 'テンプレート',
      description: 'A.',
    },
    {
      id: 'skl7654321',
      name: 'memo',
      title: 'テンプレート',
      description: 'B.',
    },
  ]
  await withServer(
    skillServer(served, {
      defaultSkill: {
        source: null,
        skill: null,
        candidates,
        more_candidates: false,
        name_match: 'many',
      },
    }),
    async (baseUrl) => {
      const result = await runAsync(
        [
          'skill',
          'get',
          '--name',
          'テンプレート',
          '--base-url',
          baseUrl,
          '--json',
        ],
        env(),
      )
      assert.deepEqual(expectSuccess(result, 'skill get').data, {
        source: null,
        project_id: null,
        skill_id: null,
        candidates,
        more_candidates: false,
        name_match: 'many',
        skill: null,
      })
    },
  )
})

test('skill get answers skill null when there is no default, and follows the directory default project', async () => {
  const served: Served[] = []
  const cwd = await mkdtemp(join(tmpdir(), 'artifactshare-cli-skill-cwd-'))
  await mkdir(join(cwd, '.artifactshare'))
  await writeFile(
    join(cwd, '.artifactshare/config.local.json'),
    JSON.stringify({ default_project_id: 'prj9' }),
  )
  try {
    await withServer(skillServer(served), async (baseUrl) => {
      const result = await runAsync(
        ['skill', 'get', '--base-url', baseUrl, '--json'],
        env(),
        { cwd },
      )
      assert.deepEqual(expectSuccess(result, 'skill get').data, {
        source: null,
        project_id: 'prj9',
        skill_id: null,
        skill: null,
      })
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
  assert.deepEqual(
    served.map((request) => request.url),
    ['/api/cli/skills/default?workspace_default=1&project_id=prj9'],
  )
})

test('skill get refuses a skill with --project, and --skill-version without a skill', async () => {
  for (const [args, message] of [
    [
      ['skl1234567', '--project', 'prj1'],
      'Pass only one of a skill, --name, --artifact, --project, or --none.',
    ],
    [
      ['--name', 'memo', '--none'],
      'Pass only one of a skill, --name, --artifact, --project, or --none.',
    ],
    [['--skill-version', '2'], '--skill-version needs a skill.'],
    [
      ['skl1234567', '--skill-version', 'two'],
      '--skill-version must be a version number.',
    ],
  ] as const) {
    const result = await runAsync(['skill', 'get', ...args, '--json'], env())
    const payload = expectFailure(result, {
      command: 'skill get',
      code: 'validation_failed',
    })
    assert.equal(payload.error.message, message)
  }
})

test('skill file reads one file of a named skill version as text', async () => {
  const served: Served[] = []
  await withServer(skillServer(served), async (baseUrl) => {
    const result = await runAsync(
      [
        'skill',
        'file',
        'references/format.md',
        '--skill',
        'skl1234567',
        '--skill-version',
        '2',
        '--base-url',
        baseUrl,
        '--json',
      ],
      env(),
    )
    assert.deepEqual(expectSuccess(result, 'skill file').data, {
      source: 'requested',
      project_id: null,
      skill_id: 'skl1234567',
      path: '/references/format.md',
      sha256: sha256Base64Url('# Format\n'),
      size: 9,
      encoding: 'utf-8',
      content: '# Format\n',
    })
  })
  assert.deepEqual(
    served.map((request) => request.url),
    ['/api/cli/skills/skl1234567/files/references/format%2Emd?version=2'],
  )
})

test('skill file reports skill_not_approved when the server refuses a script', async () => {
  await withServer(
    skillServer([], {
      file: (path) =>
        path === '/scripts/fetch_rates.py'
          ? {
              status: 403,
              body: JSON.stringify({
                error: {
                  code: 'skill-not-approved',
                  message: 'Scripts run only in the publishing workspace.',
                },
              }),
            }
          : undefined,
    }),
    async (baseUrl) => {
      const result = await runAsync(
        [
          'skill',
          'file',
          'scripts/fetch_rates.py',
          '--skill',
          'skl1234567',
          '--base-url',
          baseUrl,
          '--json',
        ],
        env(),
      )
      expectFailure(result, {
        command: 'skill file',
        code: 'skill_not_approved',
      })
    },
  )
})

test('skill file without a skill fails with no_default_skill when there is none', async () => {
  await withServer(skillServer([]), async (baseUrl) => {
    const result = await runAsync(
      ['skill', 'file', 'SKILL.md', '--base-url', baseUrl, '--json'],
      env(),
    )
    expectFailure(result, { command: 'skill file', code: 'no_default_skill' })
  })
})

test('skill path fills a verified folder, reuses it, and repairs it after tampering', async () => {
  const served: Served[] = []
  const folder = join(configHome, 'skill-cache/skl1234567/ver_2')
  await withServer(skillServer(served), async (baseUrl) => {
    const args = [
      'skill',
      'path',
      'skl1234567',
      '--base-url',
      baseUrl,
      '--json',
    ]
    const filled = expectSuccess(await runAsync(args, env()), 'skill path')
    assert.deepEqual(filled.data, {
      source: 'requested',
      project_id: null,
      skill_id: 'skl1234567',
      skill: {
        id: 'skl1234567',
        name: 'weekly-report',
        url: 'https://artifactshare.test/skills/skl1234567',
      },
      version: (await skillBody()).version,
      path: folder,
      cache: 'filled',
      scripts: [
        { path: '/scripts/count_words.py' },
        { path: '/scripts/fetch_rates.py' },
      ],
    })
    for (const [path, content] of Object.entries(FILES))
      assert.equal(await readFile(join(folder, path), 'utf8'), content)
    assert.equal(served.filter((r) => r.url.includes('/files/')).length, 4)

    served.length = 0
    const hit = expectSuccess(await runAsync(args, env()), 'skill path')
    assert.equal(hit.data.cache, 'hit')
    assert.deepEqual(
      served.map((request) => request.url),
      ['/api/cli/skills/skl1234567?choice=chosen'],
    )

    await writeFile(join(folder, 'scripts/count_words.py'), 'print("x")\n')
    await writeFile(join(folder, 'extra.txt'), 'planted\n')
    const repaired = expectSuccess(await runAsync(args, env()), 'skill path')
    assert.equal(repaired.data.cache, 'repaired')
    assert.equal(
      await readFile(join(folder, 'scripts/count_words.py'), 'utf8'),
      FILES['/scripts/count_words.py'],
    )
    assert.equal(await pathExists(join(folder, 'extra.txt')), false)
  })
})

test('skill path leaves scripts executable, and a mode change is not tampering', async () => {
  const folder = join(configHome, 'skill-cache/skl1234567/ver_2')
  const executable = async (path: string) =>
    ((await stat(join(folder, path))).mode & 0o111) !== 0
  await withServer(skillServer([]), async (baseUrl) => {
    const args = [
      'skill',
      'path',
      'skl1234567',
      '--base-url',
      baseUrl,
      '--json',
    ]
    expectSuccess(await runAsync(args, env()), 'skill path')
    assert.equal(await executable('scripts/count_words.py'), true)
    assert.equal(await executable('scripts/fetch_rates.py'), true)
    assert.equal(await executable('references/format.md'), false)
    assert.equal(await executable('SKILL.md'), false)

    await chmod(join(folder, 'scripts/count_words.py'), 0o644)
    const hit = expectSuccess(await runAsync(args, env()), 'skill path')
    assert.equal(hit.data.cache, 'hit')
    assert.equal(await executable('scripts/count_words.py'), true)
  })
})

test('skill path keeps nothing when a file fails its hash or a script is refused', async () => {
  const folder = join(configHome, 'skill-cache/skl1234567/ver_2')
  for (const [override, code] of [
    [{ status: 200, body: 'print("swapped")\n' }, 'skill_hash_mismatch'],
    [
      {
        status: 403,
        body: JSON.stringify({
          error: { code: 'skill-not-approved', message: 'Not approved.' },
        }),
      },
      'skill_not_approved',
    ],
  ] as const) {
    await withServer(
      skillServer([], {
        file: (path) =>
          path === '/scripts/fetch_rates.py' ? override : undefined,
      }),
      async (baseUrl) => {
        const result = await runAsync(
          ['skill', 'path', 'skl1234567', '--base-url', baseUrl, '--json'],
          env(),
        )
        expectFailure(result, { command: 'skill path', code })
      },
    )
    assert.equal(await pathExists(folder), false)
  }
})

test('skill default set and clear send the project found by name', async () => {
  const served: Served[] = []
  await withServer(skillServer(served), async (baseUrl) => {
    const set = await runAsync(
      [
        'skill',
        'default',
        'set',
        'skl1234567',
        '--project',
        'Reports',
        '--base-url',
        baseUrl,
        '--json',
      ],
      env(),
    )
    assert.deepEqual(expectSuccess(set, 'skill default').data, {
      project_id: 'prj1',
      skill: { id: 'skl1234567', name: 'weekly-report' },
    })
    const clear = await runAsync(
      ['skill', 'default', 'clear', '--base-url', baseUrl, '--json'],
      env(),
    )
    assert.deepEqual(expectSuccess(clear, 'skill default').data, {
      project_id: null,
      skill: null,
    })
  })
  assert.deepEqual(
    served
      .filter((request) => request.method === 'PUT')
      .map((request) => JSON.parse(request.body) as unknown),
    [{ project_id: 'prj1', skill_id: 'skl1234567' }, { skill_id: null }],
  )
})

test('skill path refuses a skill whose scripts are not approved here, even when its folder is cached', async () => {
  const served: Served[] = []
  const folder = join(configHome, 'skill-cache/skl1234567/ver_2')
  await withServer(skillServer([]), async (baseUrl) => {
    expectSuccess(
      await runAsync(
        ['skill', 'path', 'skl1234567', '--base-url', baseUrl, '--json'],
        env(),
      ),
      'skill path',
    )
  })
  await withServer(
    skillServer(served, {
      skill: (body) => ({ ...body, scripts_approved: false }),
    }),
    async (baseUrl) => {
      const result = await runAsync(
        ['skill', 'path', 'skl1234567', '--base-url', baseUrl, '--json'],
        env(),
      )
      expectFailure(result, {
        command: 'skill path',
        code: 'skill_not_approved',
      })
    },
  )
  assert.deepEqual(
    served.map((request) => request.url),
    ['/api/cli/skills/skl1234567?choice=chosen'],
  )
  assert.equal(await pathExists(folder), true)
})

test('skill default set --workspace sends the workspace default, and refuses it with --project', async () => {
  const served: Served[] = []
  await withServer(skillServer(served), async (baseUrl) => {
    const set = await runAsync(
      [
        'skill',
        'default',
        'set',
        'skl1234567',
        '--workspace',
        '--base-url',
        baseUrl,
        '--json',
      ],
      env(),
    )
    expectSuccess(set, 'skill default')
    const both = await runAsync(
      [
        'skill',
        'default',
        'clear',
        '--workspace',
        '--project',
        'Reports',
        '--base-url',
        baseUrl,
        '--json',
      ],
      env(),
    )
    assert.notEqual(both.status, 0)
  })
  assert.deepEqual(
    served
      .filter((request) => request.method === 'PUT')
      .map((request) => JSON.parse(request.body) as unknown),
    [{ workspace: true, skill_id: 'skl1234567' }],
  )
})

test('skill get lists the candidates the server offers when no default is set', async () => {
  const served: Served[] = []
  const candidates = [
    { id: 'skl1234567', name: 'weekly-report', description: 'Reports.' },
  ]
  await withServer(
    skillServer(served, {
      defaultSkill: {
        source: null,
        skill: null,
        candidates,
        more_candidates: false,
      } as never,
    }),
    async (baseUrl) => {
      const result = await runAsync(
        ['skill', 'get', '--base-url', baseUrl, '--json'],
        env(),
      )
      assert.deepEqual(expectSuccess(result, 'skill get').data, {
        source: null,
        project_id: null,
        skill_id: null,
        candidates,
        more_candidates: false,
        skill: null,
      })
    },
  )
})
