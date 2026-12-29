import type { DatabaseSync } from 'node:sqlite'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import {
  ArtifactUploadResponseSchema,
  ArtifactVersionUpdateResponseSchema,
  SkillDefaultResponseSchema,
  type SkillCheck,
} from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { actionArgs, loaderArgs } from '~/test/route-args'
import {
  SKILL_FOLDER,
  publishSkillFolder,
  seedSkillWorkspaces,
} from '~/test/skill-fixtures'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({ bucket: null as R2Bucket | null }))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      BETTER_AUTH_URL: 'https://example.com',
      APP_ENV: 'development',
      DB: createD1MockFromSqliteRef(sqliteRef),
      DEV_FLAGS: 'skills',
      get BUCKET() {
        return state.bucket
      },
    },
  }
})
import { loader as skillGetLoader } from '~/routes/api.cli.skills.$id'
import { loader as skillChooseLoader } from '~/routes/api.cli.skills.default'
import { action as updateAction } from '~/routes/api.shareables.$id.versions'
import { action as uploadAction } from '~/routes/api.shareables.uploads'
import { mcpSkillsFlags } from '~/services/mcp/identity.server'
import { createMcpServer } from '~/services/mcp/server.server'

type SkillKey = 'report' | 'memo'
type DefaultState = 'project' | 'user' | 'workspace' | 'none'
type Mode = 'cli' | 'mcp' | 'mcp-then-cli'

type Step =
  | { read: 'default' }
  | { read: 'artifact' }
  | { read: 'name'; name: string }
  | { read: 'id'; skill: SkillKey }
  | { read: 'none' }
  | { publishNewVersion: SkillKey }
  | { setDefault: SkillKey }
  | { share: 'new' | 'update' }

type Lookup =
  | { skill: SkillKey; source: string }
  | 'candidates'
  | 'no-match'
  | 'several-match'
  | 'declined'

type ShareOutcome = {
  status: SkillCheck['status'] | null
  followed: SkillKey | null
  asks: boolean
}

type Outcome = { lookup: Lookup; share?: ShareOutcome }

type Row = {
  sameTitle?: true
  steps: (hasDefault: boolean) => Step[]
  withDefault: Outcome
  withoutDefault: Outcome
}

const REPORT_TITLE = '週報'
const MEMO_TITLE = '議事メモ'

const followed = (
  skill: SkillKey | null,
  status: ShareOutcome['status'],
  asks = false,
): ShareOutcome => ({ status, followed: skill, asks })

const DECISION_TABLE: Record<string, Row> = {
  '① 何も指定しない': {
    steps: (hasDefault) =>
      hasDefault
        ? [{ read: 'default' }, { share: 'new' }]
        : [
            { read: 'default' },
            { read: 'id', skill: 'memo' },
            { share: 'new' },
          ],
    withDefault: {
      lookup: { skill: 'report', source: 'default' },
      share: followed('report', 'match'),
    },
    withoutDefault: {
      lookup: { skill: 'memo', source: 'requested' },
      share: followed('memo', 'chosen'),
    },
  },
  '② 既定と同じスキルをタイトルで指定する': {
    steps: () => [{ read: 'name', name: REPORT_TITLE }, { share: 'new' }],
    withDefault: {
      lookup: { skill: 'report', source: 'requested' },
      share: followed('report', 'match'),
    },
    withoutDefault: {
      lookup: { skill: 'report', source: 'requested' },
      share: followed('report', 'chosen'),
    },
  },
  '③ 既定と違うスキルを名前で指定する（大文字・全角でも）': {
    steps: () => [{ read: 'name', name: 'ＭＥＭＯ' }, { share: 'new' }],
    withDefault: {
      lookup: { skill: 'memo', source: 'requested' },
      share: followed('memo', 'chosen'),
    },
    withoutDefault: {
      lookup: { skill: 'memo', source: 'requested' },
      share: followed('memo', 'chosen'),
    },
  },
  '④「スキルなしで」と言う': {
    steps: () => [{ read: 'default' }, { read: 'none' }, { share: 'new' }],
    withDefault: { lookup: 'declined', share: followed(null, null) },
    withoutDefault: { lookup: 'declined', share: followed(null, null) },
  },
  '⑤ 名前が見つからない': {
    steps: () => [{ read: 'name', name: 'quarterly-review' }],
    withDefault: { lookup: 'no-match' },
    withoutDefault: { lookup: 'no-match' },
  },
  '⑥ 同じタイトルのスキルが複数ある': {
    sameTitle: true,
    steps: () => [{ read: 'name', name: 'テンプレート' }],
    withDefault: { lookup: 'several-match' },
    withoutDefault: { lookup: 'several-match' },
  },
  '⑦ 何も読まずに書いて共有した': {
    steps: () => [{ share: 'new' }],
    withDefault: {
      lookup: 'candidates',
      share: followed(null, 'not_read', true),
    },
    withoutDefault: { lookup: 'candidates', share: followed(null, null) },
  },
  '⑧ 読んだ後にスキルが更新された': {
    steps: (hasDefault) => [
      hasDefault
        ? { read: 'default' }
        : { read: 'name', name: 'weekly-report' },
      { publishNewVersion: 'report' },
      { share: 'new' },
    ],
    withDefault: {
      lookup: { skill: 'report', source: 'default' },
      share: followed('report', 'older_version', true),
    },
    withoutDefault: {
      lookup: { skill: 'report', source: 'requested' },
      share: followed('report', 'chosen'),
    },
  },
  '⑨ 既存の成果物を更新する（既定が後から変わっても）': {
    steps: (hasDefault) => [
      hasDefault
        ? { read: 'default' }
        : { read: 'name', name: 'weekly-report' },
      { share: 'new' },
      ...(hasDefault ? [{ setDefault: 'memo' } as const] : []),
      { read: 'artifact' },
      { share: 'update' },
    ],
    withDefault: {
      lookup: { skill: 'report', source: 'artifact' },
      share: followed('report', 'match'),
    },
    withoutDefault: {
      lookup: { skill: 'report', source: 'artifact' },
      share: followed('report', 'match'),
    },
  },
  '⑨b 更新なのに成果物を渡さず既定を読んだ': {
    steps: (hasDefault) => [
      hasDefault
        ? { read: 'default' }
        : { read: 'name', name: 'weekly-report' },
      { share: 'new' },
      ...(hasDefault ? [{ setDefault: 'memo' } as const] : []),
      { read: 'default' },
      { share: 'update' },
    ],
    withDefault: {
      lookup: { skill: 'memo', source: 'default' },
      share: followed('memo', 'different_skill', true),
    },
    withoutDefault: {
      lookup: 'candidates',
      share: followed('report', 'match'),
    },
  },
  '⑩ 1 回の作業で 2 つのスキルを読んだ': {
    steps: () => [
      { read: 'name', name: 'weekly-report' },
      { read: 'name', name: MEMO_TITLE },
      { share: 'new' },
    ],
    withDefault: {
      lookup: { skill: 'memo', source: 'requested' },
      share: followed('memo', 'chosen'),
    },
    withoutDefault: {
      lookup: { skill: 'memo', source: 'requested' },
      share: followed('memo', 'chosen'),
    },
  },
}

const DEFAULT_STATES: DefaultState[] = ['project', 'user', 'workspace', 'none']
const MODES: Mode[] = ['cli', 'mcp', 'mcp-then-cli']

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const CLI: CliAuthority = { kind: 'unrestricted' }
const MEMO_FOLDER = {
  'SKILL.md': `---
name: memo
description: Writes a one-page memo.
---

# Memo
`,
}

let db: Kysely<DB>
let skills: Record<SkillKey, string>

beforeEach(async () => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.bucket = r2OnMemory()
  seedSkillWorkspaces(created.sqlite)
  const report = await publishSkillFolder(owner)
  const memo = await publishSkillFolder(owner, MEMO_FOLDER)
  skills = { report: report.id, memo: memo.id }
  sql(
    `UPDATE shareables SET visibility = 'workspace', title_override = ? WHERE id = ?`,
    REPORT_TITLE,
    report.id,
  )
  sql(
    `UPDATE shareables SET visibility = 'workspace', title_override = ? WHERE id = ?`,
    MEMO_TITLE,
    memo.id,
  )
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function sql(statement: string, ...params: string[]) {
  sqliteRef.current!.prepare(statement).run(...params)
}

function setDefault(where: DefaultState, skill: SkillKey) {
  const id = skills[skill]
  const at = '2026-01-01T00:00:00.000Z'
  switch (where) {
    case 'project':
      sql(
        `INSERT INTO project_default_skills (project_container_id, skill_shareable_id, set_by_id, set_at)
         VALUES ('p1', ?, 'u1', ?)
         ON CONFLICT (project_container_id) DO UPDATE SET skill_shareable_id = excluded.skill_shareable_id`,
        id,
        at,
      )
      return
    case 'user':
      sql(
        `INSERT INTO user_default_skills (user_id, workspace_id, skill_shareable_id, set_at)
         VALUES ('u1', 'ws1', ?, ?)
         ON CONFLICT (user_id, workspace_id) DO UPDATE SET skill_shareable_id = excluded.skill_shareable_id`,
        id,
        at,
      )
      return
    case 'workspace':
      sql(
        `INSERT INTO workspace_skill_settings (workspace_id, default_skill_shareable_id, updated_at)
         VALUES ('ws1', ?, ?)
         ON CONFLICT (workspace_id) DO UPDATE SET default_skill_shareable_id = excluded.default_skill_shareable_id`,
        id,
        at,
      )
      return
    case 'none':
      return
  }
}

function skillKey(id: string): SkillKey {
  const key = (Object.keys(skills) as SkillKey[]).find(
    (candidate) => skills[candidate] === id,
  )
  if (!key) throw new Error(`unknown skill ${id}`)
  return key
}

function lookupSource(source: string): string {
  return ['project', 'user', 'workspace'].includes(source) ? 'default' : source
}

async function callTool(name: string, args: Record<string, unknown>) {
  const server = createMcpServer({
    identity: { userId: owner.id, clientId: null, scopes: [], mode: 'dev' },
    readOnly: false,
    ...(await mcpSkillsFlags(db, owner.id)),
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
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
  )
  const { result } = (await response.json()) as {
    result: { structuredContent?: Record<string, unknown>; isError?: boolean }
  }
  expect(result.isError).toBeFalsy()
  return result.structuredContent!
}

type ReadStep = Extract<Step, { read: string }>

async function mcpRead(step: ReadStep, artifactId: string | null) {
  const args =
    step.read === 'default'
      ? { project_id: 'p1' }
      : step.read === 'artifact'
        ? { artifact_id: artifactId }
        : step.read === 'name'
          ? { name: step.name }
          : step.read === 'id'
            ? { skill_id: skills[step.skill] }
            : { none: true }
  const result = await callTool('get_skill', args)
  return lookupOf(
    result as {
      source: string | null
      skill: { id: string } | null
      name_match?: 'none' | 'many'
    },
    step,
  )
}

async function cliRead(step: ReadStep, artifactId: string | null) {
  if (step.read === 'id') {
    await cliGet(skills[step.skill], 'chosen')
    return lookupOf(
      { source: 'requested', skill: { id: skills[step.skill] } },
      step,
    )
  }
  const query = new URLSearchParams({ workspace_default: '1' })
  if (step.read === 'default') query.set('project_id', 'p1')
  if (step.read === 'artifact') query.set('artifact_id', artifactId!)
  if (step.read === 'name') query.set('name', step.name)
  if (step.read === 'none') query.set('none', '1')
  const response = await skillChooseLoader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/default?${query}`,
      user: owner,
      authSource: 'bearer',
      cliAuthority: CLI,
    }) as never,
  )
  expect(response.status).toBe(200)
  const body = SkillDefaultResponseSchema.parse(await response.json())
  if (body.skill)
    await cliGet(
      body.skill.id,
      body.source === 'requested' ? 'chosen' : 'default',
    )
  return lookupOf(body, step)
}

async function cliGet(skillId: string, choice: 'default' | 'chosen') {
  const response = await skillGetLoader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/${skillId}?choice=${choice}`,
      params: { id: skillId },
      user: owner,
      authSource: 'bearer',
      cliAuthority: CLI,
    }) as never,
  )
  expect(response.status).toBe(200)
}

function lookupOf(
  body: {
    source: string | null
    skill: { id: string } | null
    name_match?: 'none' | 'many'
  },
  step: ReadStep,
): Lookup {
  if (body.skill)
    return {
      skill: skillKey(body.skill.id),
      source: lookupSource(body.source!),
    }
  if (step.read === 'none') return 'declined'
  if (body.name_match === 'none') return 'no-match'
  if (body.name_match === 'many') return 'several-match'
  return 'candidates'
}

async function share(
  mode: 'cli' | 'mcp',
  kind: 'new' | 'update',
  artifactId: string | null,
) {
  if (mode === 'mcp') {
    const result =
      kind === 'new'
        ? await callTool('share_artifact', {
            content: '# Weekly\n\nAll done.\n',
            project_id: 'p1',
          })
        : await callTool('update_artifact', {
            id: artifactId,
            content: '# Weekly\n\nRewritten.\n',
          })
    return {
      id: String(result.id ?? artifactId),
      check: (result.skill_check as SkillCheck | undefined) ?? null,
    }
  }
  const form = new FormData()
  form.append(
    'file',
    new File(['# Weekly\n\nAll done.\n'], 'weekly.md', {
      type: 'text/markdown',
    }),
  )
  if (kind === 'new') {
    form.set('container_id', 'p1')
    form.set('visibility', 'project')
    const response = await uploadAction(
      actionArgs({
        request: new Request(
          'https://artifactshare.test/api/shareables/uploads',
          { method: 'POST', body: form },
        ),
        user: owner,
        authSource: 'bearer',
        cliAuthority: CLI,
      }) as never,
    )
    const body = ArtifactUploadResponseSchema.parse(await response.json())
    return { id: body.id, check: body.skill_check ?? null }
  }
  const response = await updateAction(
    actionArgs({
      request: new Request(
        `https://artifactshare.test/api/shareables/${artifactId}/versions`,
        { method: 'POST', body: form },
      ),
      params: { id: artifactId! },
      user: owner,
      authSource: 'bearer',
      cliAuthority: CLI,
    }) as never,
  )
  const body = ArtifactVersionUpdateResponseSchema.parse(await response.json())
  return { id: artifactId!, check: body.skill_check ?? null }
}

function followedSkill(artifactId: string): SkillKey | null {
  const row = sqliteRef
    .current!.prepare(
      `SELECT version_skills.skill_shareable_id
         FROM versions
         LEFT JOIN version_skills ON version_skills.version_id = versions.id
        WHERE versions.shareable_id = ?
        ORDER BY versions.number DESC
        LIMIT 1`,
    )
    .get(artifactId) as { skill_shareable_id: string | null } | undefined
  return row?.skill_shareable_id ? skillKey(row.skill_shareable_id) : null
}

async function run(steps: Step[], mode: Mode, defaults: DefaultState) {
  const readOn = mode === 'cli' ? cliRead : mcpRead
  const shareOn = mode === 'mcp' ? 'mcp' : 'cli'
  let artifactId: string | null = null
  let lookup: Lookup = 'candidates'
  let shared: ShareOutcome | undefined
  for (const step of steps) {
    if ('read' in step) lookup = await readOn(step, artifactId)
    else if ('publishNewVersion' in step)
      await publishSkillFolder(owner, {
        ...SKILL_FOLDER,
        'references/format.md': '# Format\n\nTwo headings per project.\n',
      })
    else if ('setDefault' in step) setDefault(defaults, step.setDefault)
    else {
      const result = await share(shareOn, step.share, artifactId)
      artifactId = result.id
      shared = {
        status: result.check?.status ?? null,
        followed: followedSkill(result.id),
        asks: result.check?.message.includes('Ask the user') ?? false,
      }
    }
  }
  return shared ? { lookup, share: shared } : { lookup }
}

describe('the skill an agent follows', () => {
  for (const [row, spec] of Object.entries(DECISION_TABLE))
    for (const defaults of DEFAULT_STATES)
      for (const mode of MODES)
        test(`${row} / default: ${defaults} / ${mode}`, async () => {
          if (spec.sameTitle)
            sql(
              `UPDATE shareables SET title_override = 'テンプレート' WHERE id IN (?, ?)`,
              skills.report,
              skills.memo,
            )
          setDefault(defaults, 'report')
          const hasDefault = defaults !== 'none'
          const outcome = await run(spec.steps(hasDefault), mode, defaults)
          expect(outcome).toEqual(
            hasDefault ? spec.withDefault : spec.withoutDefault,
          )
        })
})
