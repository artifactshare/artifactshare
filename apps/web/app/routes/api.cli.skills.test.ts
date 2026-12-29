import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillListResponseSchema,
  SkillPublishResponseSchema,
  skillFolderSha256,
} from '@artifactshare/contract'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { computeFileSha256 } from '~/lib/sha256'
import { agentAuthority, sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { routeContext } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({
  devFlags: 'skills',
  bucket: null as R2Bucket | null,
}))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      BETTER_AUTH_URL: 'https://example.com',
      APP_ENV: 'development',
      DB: createD1MockFromSqliteRef(sqliteRef),
      get DEV_FLAGS() {
        return state.devFlags
      },
      get BUCKET() {
        return state.bucket
      },
    },
  }
})
import { action, loader } from './api.cli.skills'

const AT = '2026-01-01T00:00:00.000Z'
const owner = sessionUser({ selfUploadEnabled: true, hd: 'example.com' })

const SKILL_MD = `---
name: weekly-report
description: Writes the weekly report from the team's notes.
---

# Weekly report

Run scripts/count_words.py, then read references/format.md.
`

const FOLDER = {
  'SKILL.md': SKILL_MD,
  'scripts/count_words.py':
    'import sys\nprint(len(sys.stdin.read().split()))\n',
  'scripts/open_notes.sh': '#!/bin/sh\nopen ~/notes\n',
  'references/format.md': '# Format\n\nOne heading per project.\n',
}

beforeEach(() => {
  const { sqlite } = createMigratedInMemoryDb()
  sqliteRef.current = sqlite
  state.devFlags = 'skills'
  state.bucket = r2OnMemory()
  sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at)
      VALUES ('ws1', 'example.com', 'Workspace', '${AT}');
    INSERT INTO users (
      id, email, email_verified, name, created_at, updated_at, workspace_id
    ) VALUES ('u1', 'u1@example.test', 1, 'Owner', '${AT}', '${AT}', 'ws1');
    INSERT INTO workspace_members (
      workspace_id, user_id, role, status, created_at, updated_at
    ) VALUES ('ws1', 'u1', 'member', 'active', '${AT}', '${AT}');
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('inbox-1', 'ws1', 'inbox', 'u1', 'u1', 'Files', '${AT}', '${AT}');
  `)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function publish(
  folder: Record<string, string>,
  fields: Record<string, string> = {},
  cliAuthority: CliAuthority | null = null,
) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  for (const [path, content] of Object.entries(folder))
    form.append('file', new File([content], path))
  return action({
    request: new Request('https://artifactshare.test/api/cli/skills', {
      method: 'POST',
      body: form,
    }),
    context: routeContext({ user: owner, authSource: 'bearer', cliAuthority }),
    params: {},
  } as never)
}

async function published(response: Response) {
  return SkillPublishResponseSchema.parse(await response.json())
}

async function errorCode(response: Response) {
  return ApiErrorResponseSchema.parse(await response.json()).error.code
}

function rows(query: string, ...params: string[]) {
  return sqliteRef.current!.prepare(query).all(...params)
}

async function folderHash(folder: Record<string, string>) {
  return await skillFolderSha256(
    await Promise.all(
      Object.entries(folder).map(async ([path, content]) => ({
        path: `/${path}`,
        sha256: await computeFileSha256(
          new TextEncoder().encode(content).buffer,
        ),
      })),
    ),
  )
}

test('publishes a folder as a skill', async () => {
  const response = await publish(FOLDER)

  expect(response.status).toBe(200)
  const body = await published(response)
  expect(body).toMatchObject({
    name: 'weekly-report',
    version_number: 1,
    folder_sha256: await folderHash(FOLDER),
    visibility: 'private',
    created: true,
  })
  expect(body.url).toBe(`https://artifactshare.test/skills/${body.id}`)
  expect(
    rows('SELECT name, artifact_kind FROM shareables WHERE id = ?', body.id),
  ).toEqual([{ name: 'weekly-report', artifact_kind: 'skill' }])
  expect(
    rows(
      'SELECT artifact_kind, entrypoint_path FROM versions WHERE id = ?',
      body.version_id,
    ),
  ).toEqual([{ artifact_kind: 'static_site', entrypoint_path: '/SKILL.md' }])
  expect(
    rows(
      'SELECT path, mime_type FROM version_files WHERE version_id = ? ORDER BY path',
      body.version_id,
    ),
  ).toEqual([
    { path: '/SKILL.md', mime_type: 'text/markdown; charset=utf-8' },
    {
      path: '/references/format.md',
      mime_type: 'text/markdown; charset=utf-8',
    },
    { path: '/scripts/count_words.py', mime_type: 'text/plain; charset=utf-8' },
    { path: '/scripts/open_notes.sh', mime_type: 'text/plain; charset=utf-8' },
  ])
  expect(rows('SELECT * FROM skill_versions')).toEqual([
    {
      version_id: body.version_id,
      name: 'weekly-report',
      description: "Writes the weekly report from the team's notes.",
      folder_sha256: body.folder_sha256,
      source_url: null,
    },
  ])
})

test('a skill is limited by its size, not by the 50 files a static site can hold', async () => {
  const assets = Object.fromEntries(
    Array.from({ length: 120 }, (_, index) => [
      `assets/part-${index}.css`,
      `.part-${index} { color: red; }\n`,
    ]),
  )
  const tooMany = Object.fromEntries(
    Array.from({ length: 1001 }, (_, index) => [`assets/${index}.css`, 'a{}']),
  )

  const response = await publish({ ...FOLDER, ...assets })
  const refused = await publish({ ...FOLDER, ...tooMany })

  expect(response.status).toBe(200)
  expect((await published(response)).version_number).toBe(1)
  expect(refused.status).toBe(400)
  expect(await refused.json()).toMatchObject({
    error: {
      code: 'too-many-files',
      message: 'A skill can include at most 500 files.',
    },
  })
})

test('a skill published into a project is shared with the project', async () => {
  sqliteRef.current!.exec(`
    INSERT INTO artifact_containers (
      id, workspace_id, kind, created_by_id, name, created_at, updated_at
    ) VALUES ('prj-1', 'ws1', 'project', 'u1', 'Reports', '${AT}', '${AT}');
    INSERT INTO project_members (container_id, user_id, joined_at, last_seen_at)
      VALUES ('prj-1', 'u1', '${AT}', '${AT}');
  `)

  const body = await published(await publish(FOLDER, { container_id: 'prj-1' }))

  expect(body.visibility).toBe('project')
  expect(
    rows(
      'SELECT visibility, container_id FROM shareables WHERE id = ?',
      body.id,
    ),
  ).toEqual([{ visibility: 'project', container_id: 'prj-1' }])
})

test('publishing the same skill name again adds a version at the same address', async () => {
  const first = await published(await publish(FOLDER))
  const edited = { ...FOLDER, 'references/format.md': '# Format\n\nShorter.\n' }

  const response = await publish(edited)

  expect(response.status).toBe(200)
  const second = await published(response)
  expect(second).toMatchObject({
    id: first.id,
    url: first.url,
    version_number: 2,
    folder_sha256: await folderHash(edited),
    created: false,
  })
  expect(second.folder_sha256).not.toBe(first.folder_sha256)
  expect(
    rows('SELECT current_version_id FROM shareables WHERE id = ?', first.id),
  ).toEqual([{ current_version_id: second.version_id }])
  expect(rows('SELECT version_id FROM skill_versions')).toHaveLength(2)
})

test('publishes a new version to the skill named by skill_id', async () => {
  const first = await published(await publish(FOLDER))

  const response = await publish(
    { ...FOLDER, 'SKILL.md': SKILL_MD.replace('weekly-report', 'team-report') },
    { skill_id: first.id },
  )

  expect(response.status).toBe(200)
  expect(await published(response)).toMatchObject({
    id: first.id,
    name: 'team-report',
    version_number: 2,
  })
  expect(rows('SELECT name FROM shareables')).toEqual([{ name: 'team-report' }])
})

test('rejects invalid frontmatter with the file and the problem and writes nothing', async () => {
  const put = vi.spyOn(state.bucket!, 'put')

  const response = await publish({
    ...FOLDER,
    'SKILL.md': SKILL_MD.replace('name: weekly-report', 'name: Weekly Report'),
  })

  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({
    error: {
      code: 'invalid-skill',
      message:
        'SKILL.md: name "Weekly Report" must be at most 64 lowercase letters, digits, and single hyphens',
      details: {
        path: 'SKILL.md',
        problem:
          'name "Weekly Report" must be at most 64 lowercase letters, digits, and single hyphens',
      },
    },
  })
  expect(rows('SELECT id FROM shareables')).toEqual([])
  expect(put).not.toHaveBeenCalled()
})

test('refuses to publish while the skills flag is off and writes nothing', async () => {
  state.devFlags = 'bot-members'

  const response = await publish(FOLDER)

  expect(response.status).toBe(403)
  expect(await errorCode(response)).toBe('feature-disabled')
  expect(rows('SELECT id FROM shareables')).toEqual([])
})

test('refuses agent credentials', async () => {
  const response = await publish(FOLDER, {}, agentAuthority())

  expect(response.status).toBe(403)
  expect(await errorCode(response)).toBe('scope-denied')
  expect(rows('SELECT id FROM shareables')).toEqual([])
})

test('does not replace an artifact that is not a skill', async () => {
  sqliteRef.current!.exec(`
    INSERT INTO shareables (
      id, workspace_id, owner_user_id, name, artifact_kind, visibility,
      created_at, updated_at, container_id
    ) VALUES ('site123456', 'ws1', 'u1', 'Site', 'static_site', 'private',
      '${AT}', '${AT}', 'inbox-1');
  `)

  const response = await publish(FOLDER, { skill_id: 'site123456' })

  expect(response.status).toBe(403)
  expect(await errorCode(response)).toBe('copy-forbidden')
  expect(rows('SELECT version_id FROM skill_versions')).toEqual([])
})

function list(cliAuthority: CliAuthority | null = null) {
  return loader({
    request: new Request('https://artifactshare.test/api/cli/skills'),
    url: new URL('https://artifactshare.test/api/cli/skills'),
    context: routeContext({ user: owner, authSource: 'bearer', cliAuthority }),
    params: {},
  } as never)
}

test('lists the skills with who can use them, where they are defaults, and the default the AI falls back to', async () => {
  const skill = await published(await publish(FOLDER))
  sqliteRef
    .current!.prepare(
      "INSERT INTO user_default_skills (user_id, workspace_id, skill_shareable_id, set_at) VALUES ('u1', 'ws1', ?, ?)",
    )
    .run(skill.id, AT)

  const response = await list()

  expect(response.status).toBe(200)
  const body = SkillListResponseSchema.parse(await response.json())
  expect(body.skills).toEqual([
    {
      id: skill.id,
      name: 'weekly-report',
      title: 'weekly-report',
      description: "Writes the weekly report from the team's notes.",
      url: `https://artifactshare.test/skills/${skill.id}`,
      version: 1,
      updated_at: expect.any(String),
      audience: { kind: 'only_owner', mine: true },
      defaults: [{ kind: 'user' }],
      made_count: 0,
      has_scripts: true,
      mine: true,
    },
  ])
  expect(body.default_chain).toEqual({
    project: null,
    user: { id: skill.id, name: 'weekly-report', title: 'weekly-report' },
    workspace: null,
    effective: 'user',
  })
})

test('lists no skills while the skills flag is off', async () => {
  await publish(FOLDER)
  state.devFlags = ''

  const response = await list()

  expect(response.status).toBe(403)
  expect(await errorCode(response)).toBe('feature-disabled')
})
