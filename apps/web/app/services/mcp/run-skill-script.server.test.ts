import type { DatabaseSync } from 'node:sqlite'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import {
  SKILL_FOLDER,
  publishSkillFolder,
  seedSkillWorkspaces,
  shareSkill,
} from '~/test/skill-fixtures'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import { putSkillRunOutput } from '~/services/skill/skill-run-outputs.server'
import type {
  SkillRunRequest,
  SkillRunResult,
} from '~/services/skill/skill-run-policy.server'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({
  devFlags: 'skills',
  bucket: null as R2Bucket | null,
  runner: null as {
    run: (request: SkillRunRequest) => Promise<SkillRunResult>
  } | null,
}))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      APP_ENV: 'development',
      BETTER_AUTH_URL: 'https://example.com',
      DB: createD1MockFromSqliteRef(sqliteRef),
      get DEV_FLAGS() {
        return state.devFlags
      },
      get BUCKET() {
        return state.bucket
      },
      get SKILL_RUNNER() {
        return state.runner
      },
    },
  }
})
import { mcpSkillsFlags } from './identity.server'
import { createMcpServer } from './server.server'

const RUN_ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const REPORT = '# Weekly report\n\n4 words\n'
const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
let db: Kysely<DB>
let requests: SkillRunRequest[]

type ScriptRun = Exclude<SkillRunResult, { status: 'refused' }>

function completed(overrides: Partial<ScriptRun> = {}): ScriptRun {
  return {
    status: 'ran',
    verdict: { status: 'completed' },
    size: 'lite',
    runId: RUN_ID,
    exitCode: 0,
    stdout: '4\n',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    outputs: [],
    timing: {
      queuedMs: 0,
      setupMs: 6000,
      runMs: 300,
      totalMs: 6400,
      coldStart: true,
    },
    billedLiteSeconds: 7,
    ...overrides,
  }
}

function runnerAnswering(
  answer: (request: SkillRunRequest) => Promise<SkillRunResult>,
) {
  state.runner = {
    run: (request) => {
      requests.push(request)
      return answer(request)
    },
  }
}

beforeEach(() => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.devFlags = 'skills'
  state.bucket = r2OnMemory()
  requests = []
  runnerAnswering(async (request) => {
    const ref = await putSkillRunOutput(state.bucket!, {
      runId: RUN_ID,
      index: 0,
      userId: request.userId,
      name: 'report.md',
      bytes: new TextEncoder().encode(REPORT),
      now: Date.now(),
    })
    return completed({
      outputs: [{ name: 'report.md', size: REPORT.length, ref, text: REPORT }],
    })
  })
  seedSkillWorkspaces(created.sqlite)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function callMcp(
  userId: string,
  method: string,
  params: Record<string, unknown> = {},
) {
  const server = createMcpServer({
    identity: { userId, clientId: null, scopes: [], mode: 'dev' },
    readOnly: false,
    ...(await mcpSkillsFlags(db, userId)),
    db,
    executionContext: { waitUntil: vi.fn() } as unknown as ExecutionContext,
    baseUrl: 'https://artifactshare.test',
    rateLimiters: { perUser: null, perWorkspace: null },
  })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  const response = await transport.handleRequest(
    new Request('https://artifactshare.test/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  )
  return (await response.json()) as {
    result?: Record<string, unknown>
    error?: unknown
  }
}

async function callTool(
  userId: string,
  name: string,
  args: Record<string, unknown> = {},
) {
  const { result } = await callMcp(userId, 'tools/call', {
    name,
    arguments: args,
  })
  return result as {
    content: Array<{ type: string; text: string }>
    structuredContent?: Record<string, unknown>
    isError?: boolean
  }
}

async function sharedSkill() {
  const skill = await publishSkillFolder(owner)
  shareSkill(sqliteRef.current!, skill.id)
  return skill
}

function runs() {
  return sqliteRef
    .current!.prepare(
      'SELECT workspace_id, user_id, script_path, status, exit_code, billed_lite_seconds FROM skill_runs ORDER BY started_at, id',
    )
    .all()
}

function toolError(result: Awaited<ReturnType<typeof callTool>>) {
  expect(result.isError).toBe(true)
  return JSON.parse(result.content[0]!.text).error as Record<string, unknown>
}

test('offers run_skill_script and points the agent at it only while skills are on', async () => {
  const initialize = {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  }
  const tools = async () =>
    (await callMcp('u2', 'tools/list')).result!.tools as Array<{
      name: string
      description: string
    }>
  const names = async () => (await tools()).map((tool) => tool.name)

  const on = await names()
  const run = (await tools()).find((tool) => tool.name === 'run_skill_script')
  const onInit = await callMcp('u2', 'initialize', initialize)
  state.devFlags = ''
  const off = await names()

  expect(on).toContain('run_skill_script')
  expect(onInit.result?.instructions).toMatch(
    /Run the skill's scripts with run_skill_script/,
  )
  expect(run?.description).toContain(
    'Limits per run: 60 seconds, 1 GB of memory, 10 MB of output in up to 100 files.',
  )
  expect(off).not.toContain('run_skill_script')
})

test('advertises output_ref on share_artifact and update_artifact only while skills are on', async () => {
  type ListedTool = {
    name: string
    description: string
    inputSchema: { properties: Record<string, unknown>; required?: string[] }
  }
  const listed = async () => {
    const { result } = await callMcp('u2', 'tools/list')
    const tools = result!.tools as ListedTool[]
    return ['share_artifact', 'update_artifact'].map((name) =>
      tools.find((tool) => tool.name === name)!,
    )
  }

  const on = await listed()
  state.devFlags = ''
  const off = await listed()
  const sharedWithRef = await callTool('u2', 'share_artifact', {
    output_ref: 'out_x_0',
  })

  for (const tool of on) {
    expect(Object.keys(tool.inputSchema.properties)).toContain('output_ref')
    expect(tool.inputSchema.required ?? []).not.toContain('content')
    expect(tool.description).toContain('output_ref')
  }
  for (const tool of off) {
    expect(Object.keys(tool.inputSchema.properties)).not.toContain('output_ref')
    expect(tool.inputSchema.required).toContain('content')
    expect(tool.description).not.toMatch(/output_ref|run_skill_script/)
  }
  expect(off.map((tool) => tool.description)).toEqual([
    'Share one HTML or Markdown document from the content input and return its stable Artifact Share link. Images must be embedded as base64 data URIs; local image files can be sent with the CLI, and missing_images lists the ones the Markdown refers to. The visibility input controls who can view the artifact, and project_id files it under an existing project.',
    'Replace an existing artifact with a new HTML or Markdown version while keeping the same share link. The content input must contain the complete new source. Images a Markdown artifact already has stay when the new source still refers to them by the same path. Use an artifact id returned by share_artifact or list_artifacts.',
  ])
  expect(sharedWithRef.isError).toBe(true)
  expect(sharedWithRef.content[0]!.text).toMatch(/content/)
  expect(
    sqliteRef.current!.prepare('SELECT COUNT(*) AS n FROM shareables').get(),
  ).toEqual({ n: 0 })
})

test("runs a script of the workspace's skill on the runner and returns its output by reference", async () => {
  const skill = await sharedSkill()

  const result = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/count_words.py',
    args: ['draft.md'],
    inputs: { 'draft.md': 'one two three four' },
  })

  expect(result.isError).toBeUndefined()
  expect(result.structuredContent).toEqual({
    ok: true,
    skill_id: skill.id,
    version: 1,
    script: '/scripts/count_words.py',
    exit_code: 0,
    stdout: '4\n',
    stderr: '',
    stdout_truncated: false,
    stderr_truncated: false,
    outputs: [
      {
        name: 'report.md',
        size: REPORT.length,
        output_ref: `out_${RUN_ID}_0`,
        text: REPORT,
      },
    ],
    timing: {
      queued_ms: 0,
      setup_ms: 6000,
      run_ms: 300,
      total_ms: 6400,
      cold_start: true,
    },
  })
  expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent)
  expect(requests).toEqual([
    {
      workspaceId: 'ws1',
      userId: 'u2',
      tier: 'free',
      versionId: expect.any(String),
      files: expect.arrayContaining([
        {
          path: '/scripts/count_words.py',
          r2Key: expect.any(String),
          sha256: expect.any(String),
        },
      ]),
      script: { path: '/scripts/count_words.py' },
      args: ['draft.md'],
      inputs: { 'draft.md': 'one two three four' },
      startSize: 'lite',
    },
  ])
  expect(requests[0]!.files.map((file) => file.path).sort()).toEqual([
    '/SKILL.md',
    '/references/format.md',
    '/scripts/count_words.py',
    '/scripts/fetch_rates.py',
  ])
  expect(runs()).toEqual([
    {
      workspace_id: 'ws1',
      user_id: 'u2',
      script_path: '/scripts/count_words.py',
      status: 'completed',
      exit_code: 0,
      billed_lite_seconds: 7,
    },
  ])
})

test("sends the workspace's plan tier to the runner", async () => {
  const skill = await sharedSkill()
  sqliteRef.current!.exec(
    "UPDATE workspaces SET plan = 'plus' WHERE id = 'ws1'",
  )

  await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/count_words.py',
  })

  expect(requests[0]?.tier).toBe('individual')
})

test('runs every script of the skill first, and tells the agent which hosts a script that reached for the network needed and how to run it locally', async () => {
  const skill = await sharedSkill()
  runnerAnswering(() =>
    Promise.resolve(
      completed({
        verdict: {
          status: 'needs-network',
          hosts: ['api.example.com', '93.184.216.34:443'],
        },
        exitCode: 1,
        stderr: 'urllib.error.URLError\n',
      }),
    ),
  )

  const network = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/fetch_rates.py',
  })

  expect(network.isError).toBeUndefined()
  expect(network.structuredContent).toMatchObject({
    ok: false,
    code: 'needs-network',
    message: expect.stringMatching(
      /tried to reach api\.example\.com, 93\.184\.216\.34:443.*Run it on the user's machine with local_command/,
    ),
    local_command: `npx --yes @artifactshare/cli skill path ${skill.id}`,
    network_hosts: ['api.example.com', '93.184.216.34:443'],
    script: '/scripts/fetch_rates.py',
    exit_code: 1,
    outputs: [],
  })
  expect(requests.map((request) => request.script.path)).toEqual([
    '/scripts/fetch_rates.py',
  ])
  expect(runs()).toMatchObject([
    { status: 'needs-network', billed_lite_seconds: 7 },
  ])
})

test('answers a script that needed the network from memory the next time it runs with the same args, and runs it again with other args', async () => {
  const skill = await sharedSkill()
  runnerAnswering(() =>
    Promise.resolve(
      completed({
        verdict: { status: 'needs-network', hosts: ['api.example.com'] },
        exitCode: 1,
        runId: crypto.randomUUID(),
      }),
    ),
  )
  const call = (args: string[]) =>
    callTool('u2', 'run_skill_script', {
      skill_id: skill.id,
      script: 'scripts/fetch_rates.py',
      args,
    })

  await call(['--day', 'today'])
  const again = await call(['--day', 'today'])
  await call(['--offline'])

  expect(again.structuredContent).toMatchObject({
    ok: false,
    code: 'needs-network',
    message: expect.stringMatching(
      /^An earlier run of this version of the script with the same args ended this way, so it did not run again\. The script tried to reach api\.example\.com/,
    ),
    local_command: `npx --yes @artifactshare/cli skill path ${skill.id}`,
    network_hosts: ['api.example.com'],
  })
  expect(again.structuredContent).not.toHaveProperty('exit_code')
  expect(requests.map((request) => request.args)).toEqual([
    ['--day', 'today'],
    ['--offline'],
  ])
  expect(runs()).toMatchObject([
    { status: 'needs-network', billed_lite_seconds: 7 },
    { status: 'needs-network', billed_lite_seconds: 0 },
    { status: 'needs-network', billed_lite_seconds: 7 },
  ])
})

test('starts a script at the large size once it has needed it for this version', async () => {
  const skill = await sharedSkill()
  runnerAnswering(() =>
    Promise.resolve(completed({ size: 'basic', runId: crypto.randomUUID() })),
  )
  const call = () =>
    callTool('u2', 'run_skill_script', {
      skill_id: skill.id,
      script: 'scripts/count_words.py',
    })

  await call()
  await call()

  expect(requests.map((request) => request.startSize)).toEqual([
    'lite',
    'basic',
  ])
})

test.each([
  [
    { status: 'needs-package', name: 'pandas' },
    { missing_package: 'pandas' },
    /needs pandas, which is not installed here/,
  ],
  [
    { status: 'needs-command', name: 'pandoc' },
    { missing_command: 'pandoc' },
    /runs pandoc, which is not installed here/,
  ],
  [
    { status: 'missing-file', path: 'notes/week.md' },
    { missing_file: 'notes/week.md' },
    /looked for notes\/week\.md, which it was not given\. If you have that file's text, pass it in inputs/,
  ],
] as const)(
  'names what a failed run needed: %o',
  async (verdict, fields, message) => {
    const skill = await sharedSkill()
    runnerAnswering(() =>
      Promise.resolve(completed({ verdict: { ...verdict }, exitCode: 1 })),
    )

    const result = await callTool('u2', 'run_skill_script', {
      skill_id: skill.id,
      script: 'scripts/count_words.py',
    })

    expect(result.structuredContent).toMatchObject({
      ok: false,
      code: verdict.status,
      message: expect.stringMatching(message),
      local_command: `npx --yes @artifactshare/cli skill path ${skill.id}`,
      ...fields,
    })
    expect(runs()).toMatchObject([{ status: verdict.status }])
  },
)

test('refuses a script of another workspace with skill-not-approved, without running it', async () => {
  const skill = await sharedSkill()

  const outsider = await callTool('x1', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/count_words.py',
  })

  expect(outsider.structuredContent).toMatchObject({
    ok: false,
    code: 'skill-not-approved',
    message: expect.stringMatching(/Continue without the script/),
  })
  expect(outsider.structuredContent).not.toHaveProperty('local_command')
  expect(requests).toEqual([])
  expect(runs()).toMatchObject([
    { workspace_id: 'ws2', user_id: 'x1', status: 'skill-not-approved' },
  ])
})

test("sends a script in a language the server does not run to the user's machine, without taking a slot", async () => {
  const skill = await publishSkillFolder(owner, {
    ...SKILL_FOLDER,
    'scripts/hello.rb': 'puts "hello"\n',
  })
  shareSkill(sqliteRef.current!, skill.id)

  const result = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/hello.rb',
  })

  expect(result.isError).toBeUndefined()
  expect(result.structuredContent).toEqual({
    ok: false,
    code: 'unsupported-runtime',
    message: expect.stringMatching(
      /ends in \.py, \.js, \.mjs, \.cjs, \.ts, or \.sh\. Run it on the user's machine with local_command/,
    ),
    local_command: `npx --yes @artifactshare/cli skill path ${skill.id}`,
    skill_id: skill.id,
    version: 1,
    script: '/scripts/hello.rb',
  })
  expect(requests).toEqual([])
  expect(runs()).toMatchObject([
    { status: 'unsupported-runtime', billed_lite_seconds: 0 },
  ])
})

test.each([
  ['rate-limited', /Too many script runs in the last minute/],
  ['repeated', /same input in the last 10 minutes/],
  ['busy', /stayed in use for 30 seconds/],
  ['quota-exceeded', /this month's script time.*Sharing still works/],
] as const)(
  'passes the gate refusal %s on with when to retry',
  async (code, message) => {
    const skill = await sharedSkill()
    const retryAt = Date.parse('2026-12-09T10:00:30.000Z')
    runnerAnswering(() =>
      Promise.resolve({
        status: 'refused',
        runId: RUN_ID,
        refusal: { code, retryAt },
      }),
    )

    const result = await callTool('u2', 'run_skill_script', {
      skill_id: skill.id,
      script: 'scripts/count_words.py',
    })

    expect(result.isError).toBeUndefined()
    expect(result.structuredContent).toMatchObject({
      ok: false,
      code,
      message: expect.stringMatching(message),
      retry_at: '2026-12-09T10:00:30.000Z',
    })
    expect(runs()).toMatchObject([{ status: code, billed_lite_seconds: 0 }])
  },
)

test.each([
  ['timeout', /60-second limit/],
  ['out-of-memory', /ran out of memory, even with 1 GB/],
  ['output-too-large', /more than 10 MB/],
] as const)(
  'reports a run stopped by %s with what it printed',
  async (status, message) => {
    const skill = await sharedSkill()
    runnerAnswering(() =>
      Promise.resolve(
        completed({
          verdict: { status },
          exitCode: 124,
          stdout: 'started\n',
        }),
      ),
    )

    const result = await callTool('u2', 'run_skill_script', {
      skill_id: skill.id,
      script: 'scripts/count_words.py',
    })

    expect(result.structuredContent).toMatchObject({
      ok: false,
      code: status,
      message: expect.stringMatching(message),
      local_command: `npx --yes @artifactshare/cli skill path ${skill.id}`,
      exit_code: 124,
      stdout: 'started\n',
      outputs: [],
    })
    expect(runs()).toMatchObject([{ status, billed_lite_seconds: 7 }])
  },
)

test('answers runner-unavailable when the runner cannot be reached', async () => {
  const skill = await sharedSkill()
  runnerAnswering(() => Promise.reject(new Error('no such service')))

  const result = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/count_words.py',
  })

  expect(result.structuredContent).toMatchObject({
    ok: false,
    code: 'runner-unavailable',
  })
  expect(runs()).toMatchObject([{ status: 'runner-unavailable' }])
})

test('answers runner-unavailable, without retrying or logging an error, where the app has no runner binding', async () => {
  const skill = await sharedSkill()
  state.runner = null
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => errors.mockRestore())

  const result = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/count_words.py',
  })

  expect(result.isError).toBeUndefined()
  expect(result.structuredContent).toEqual({
    ok: false,
    code: 'runner-unavailable',
    message:
      "The script runner is not available right now, so the script did not run. Try again shortly. Run it on the user's machine with local_command instead, from the folder it prints and with the same args; if you cannot run commands there, follow SKILL.md's fallback for this step and tell the user the step was skipped.",
    local_command: `npx --yes @artifactshare/cli skill path ${skill.id}`,
    skill_id: skill.id,
    version: 1,
    script: '/scripts/count_words.py',
  })
  expect(errors).not.toHaveBeenCalled()
  expect(runs()).toMatchObject([
    { status: 'runner-unavailable', billed_lite_seconds: 0 },
  ])
})

test('rejects a missing file, a file that is not a script, and an input name that leaves the working directory', async () => {
  const skill = await sharedSkill()

  const missing = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/nope.py',
  })
  const reference = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'references/format.md',
  })
  const escape = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/count_words.py',
    inputs: { '../x': 'y' },
  })

  expect(toolError(missing).code).toBe('skill-file-not-found')
  expect(toolError(reference).code).toBe('not-a-script')
  expect(escape.isError).toBe(true)
  expect(escape.content[0]!.text).toMatch(/inputs/)
  expect(requests).toEqual([])
  expect(runs()).toEqual([])
})

test('shares and updates an artifact from an output_ref of your own run', async () => {
  const skill = await sharedSkill()
  const run = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/count_words.py',
  })
  const [output] = run.structuredContent!.outputs as Array<{
    output_ref: string
  }>
  const ref = output!.output_ref

  const shared = await callTool('u2', 'share_artifact', { output_ref: ref })
  const id = shared.structuredContent?.id as string
  const versions = () =>
    sqliteRef
      .current!.prepare(
        'SELECT entrypoint_path FROM versions WHERE shareable_id = ? ORDER BY created_at',
      )
      .all(id)
  const stored = async () => {
    const row = sqliteRef
      .current!.prepare(
        'SELECT r2_key FROM versions WHERE shareable_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(id) as { r2_key: string }
    return await (await state.bucket!.get(row.r2_key))!.text()
  }

  expect(shared.isError).toBeUndefined()
  expect(shared.structuredContent?.title).toBe('Weekly report')
  expect(await stored()).toBe(REPORT)
  expect(versions()).toEqual([{ entrypoint_path: '/artifact.md' }])

  const updated = await callTool('u2', 'update_artifact', {
    id,
    output_ref: ref,
  })
  expect(updated.isError).toBeUndefined()
  expect(versions()).toHaveLength(2)
  expect(await stored()).toBe(REPORT)
})

test('ties a file shared by output_ref to the skill whose script wrote it, not to the skill read last', async () => {
  const skill = await sharedSkill()
  const memo = await publishSkillFolder(owner, {
    'SKILL.md':
      '---\nname: memo\ndescription: Writes a one-page memo.\n---\n\n# Memo\n',
  })
  shareSkill(sqliteRef.current!, memo.id)
  const run = await callTool('u2', 'run_skill_script', {
    skill_id: skill.id,
    script: 'scripts/count_words.py',
  })
  const [output] = run.structuredContent!.outputs as Array<{
    output_ref: string
  }>
  const recorded = () =>
    sqliteRef
      .current!.prepare(
        'SELECT skill_shareable_id AS skill, matched_read_id IS NOT NULL AS read FROM version_skills ORDER BY rowid DESC LIMIT 1',
      )
      .get()

  await callTool('u2', 'get_skill', { skill_id: memo.id })
  const unread = await callTool('u2', 'share_artifact', {
    output_ref: output!.output_ref,
  })
  expect(unread.structuredContent?.skill_check).toMatchObject({
    used: { skill_id: skill.id, version: 1 },
  })
  expect(recorded()).toEqual({ skill: skill.id, read: 0 })

  await callTool('u2', 'get_skill', { skill_id: skill.id })
  await callTool('u2', 'get_skill', { skill_id: memo.id })
  await callTool('u2', 'update_artifact', {
    id: unread.structuredContent?.id,
    output_ref: output!.output_ref,
    skill_id: memo.id,
  })
  expect(recorded()).toEqual({ skill: skill.id, read: 1 })
})

test("refuses another user's output_ref, an expired one, and content with output_ref", async () => {
  const theirs = await putSkillRunOutput(state.bucket!, {
    runId: RUN_ID,
    index: 0,
    userId: 'u1',
    name: 'report.md',
    bytes: new TextEncoder().encode(REPORT),
    now: Date.now(),
  })
  const stale = await putSkillRunOutput(state.bucket!, {
    runId: RUN_ID,
    index: 1,
    userId: 'u2',
    name: 'report.md',
    bytes: new TextEncoder().encode(REPORT),
    now: Date.now() - 25 * 60 * 60 * 1000,
  })

  const other = await callTool('u2', 'share_artifact', { output_ref: theirs })
  const expired = await callTool('u2', 'share_artifact', { output_ref: stale })
  const both = await callTool('u1', 'share_artifact', {
    output_ref: theirs,
    content: '# Hi',
  })
  const neither = await callTool('u1', 'share_artifact', {})

  expect(toolError(other)).toMatchObject({
    code: 'output-ref-not-found',
    message: expect.stringMatching(/only for the user who ran the script/),
  })
  expect(toolError(expired).code).toBe('output-ref-expired')
  expect(toolError(both).code).toBe('invalid-input')
  expect(toolError(neither).code).toBe('invalid-input')
  expect(
    sqliteRef.current!.prepare('SELECT COUNT(*) AS n FROM shareables').get(),
  ).toEqual({ n: 0 })
})
