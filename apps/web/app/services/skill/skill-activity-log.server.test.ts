import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { actionArgs } from '~/test/route-args'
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
import { loadAuditEventsPage } from '~/modules/membership'
import { action as setDefaultAction } from '~/routes/api.cli.skills.default'
import { action as editAction } from '~/routes/api.cli.shareables.$id.edit'
import { action as saveAction } from '~/routes/api.shareables.$id.save'

const AT = '2026-01-01T00:00:00.000Z'
const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({
  id: 'u2',
  email: 'u2@example.test',
  hd: 'example.com',
  selfUploadEnabled: true,
})
const admin = sessionUser({ id: 'u3', email: 'u3@example.test' })
let db: Kysely<DB>

beforeEach(() => {
  const fixture = createMigratedInMemoryDb()
  sqliteRef.current = fixture.sqlite
  db = fixture.db as Kysely<DB>
  state.bucket = r2OnMemory()
  seedSkillWorkspaces(fixture.sqlite)
})

afterEach(() => {
  vi.useRealTimers()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function skillLog() {
  const { events } = await loadAuditEventsPage(db, 'ws1', 1)
  return events
    .filter((event) => event.action.startsWith('skill.'))
    .reverse()
    .map((event) => ({
      action: event.action,
      actor: event.actor?.id ?? null,
      name: event.detail.name,
      ...(event.detail.skillVersion != null && {
        version: event.detail.skillVersion,
      }),
      ...(event.detail.skillSource && { source: event.detail.skillSource }),
      ...(event.detail.defaultLevel && { level: event.detail.defaultLevel }),
      ...(event.detail.projectName && { project: event.detail.projectName }),
      ...(event.action === 'skill.visibility.change' && {
        from: event.detail.from,
        to: event.detail.to,
      }),
    }))
}

function folderNamed(name: string, body = '') {
  return {
    ...SKILL_FOLDER,
    'SKILL.md': `${SKILL_FOLDER['SKILL.md'].replace('weekly-report', name)}${body}`,
  }
}

function setDefault(
  user: SessionUser,
  body: { skill_id: string | null; project_id?: string; workspace?: true },
) {
  vi.setSystemTime(Date.now() + 1)
  return setDefaultAction(
    actionArgs({
      request: new Request(
        'https://artifactshare.test/api/cli/skills/default',
        { method: 'PUT', body: JSON.stringify(body) },
      ),
      user,
      authSource: 'bearer',
    }) as never,
  )
}

function editVisibility(user: SessionUser, id: string, visibility: string) {
  return editAction(
    actionArgs({
      request: new Request(
        `https://artifactshare.test/api/cli/shareables/${id}/edit`,
        { method: 'POST', body: JSON.stringify({ visibility }) },
      ),
      params: { id },
      user,
      authSource: 'bearer',
    }) as never,
  )
}

function saveVisibility(user: SessionUser, id: string, visibility: string) {
  return saveAction(
    actionArgs({
      request: new Request(
        `https://artifactshare.test/api/shareables/${id}/save`,
        { method: 'POST', body: JSON.stringify({ visibility }) },
      ),
      params: { id },
      user,
    }) as never,
  )
}

async function sharedSkill(name: string) {
  const published = await publishSkillFolder(owner, folderNamed(name))
  await publishSkillFolder(owner, folderNamed(name, '\nSecond version.\n'))
  await editVisibility(owner, published.id, 'workspace')
  return published
}

test('each skill version published from a folder is one entry, and the same folder again adds none', async () => {
  const first = await publishSkillFolder(owner, folderNamed('minutes'))
  const unchanged = await publishSkillFolder(owner, folderNamed('minutes'))
  const second = await publishSkillFolder(
    owner,
    folderNamed('minutes', '\nKeep it short.\n'),
    { skill_id: first.id },
  )
  const byName = await publishSkillFolder(
    owner,
    folderNamed('minutes', '\nKeep it shorter.\n'),
  )

  expect([first.changed, unchanged.changed]).toEqual([true, false])
  expect([second.version_number, byName.version_number]).toEqual([2, 3])
  expect(await skillLog()).toEqual([
    {
      action: 'skill.version.publish',
      actor: 'u1',
      name: 'minutes',
      version: 1,
      source: 'folder',
    },
    {
      action: 'skill.version.publish',
      actor: 'u1',
      name: 'minutes',
      version: 2,
      source: 'to',
    },
    {
      action: 'skill.version.publish',
      actor: 'u1',
      name: 'minutes',
      version: 3,
      source: 'folder',
    },
  ])
})

test('a refused publish adds no entry', async () => {
  const skill = await publishSkillFolder(owner, folderNamed('minutes'))
  sqliteRef
    .current!.prepare(
      "INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at) VALUES ('page1', 'ws1', 'u1', 'Notes.html', 'html_page', 'private', 'inbox-u1', ?, ?)",
    )
    .run(AT, AT)

  await expect(
    publishSkillFolder(owner, { 'SKILL.md': '# No frontmatter\n' }),
  ).rejects.toThrow()
  await expect(
    publishSkillFolder(owner, folderNamed('notes'), { skill_id: 'page1' }),
  ).rejects.toThrow()
  await expect(
    publishSkillFolder(member, folderNamed('minutes', '\nMine now.\n'), {
      skill_id: skill.id,
    }),
  ).rejects.toThrow()

  expect((await skillLog()).map((entry) => entry.version)).toEqual([1])
})

test('setting and clearing a default is one entry each at its level, and a repeat adds none', async () => {
  const reports = await sharedSkill('reports')
  const minutes = await sharedSkill('minutes')
  const before = (await skillLog()).length

  const responses = [
    await setDefault(owner, { project_id: 'p1', skill_id: reports.id }),
    await setDefault(owner, { project_id: 'p1', skill_id: reports.id }),
    await setDefault(owner, { project_id: 'p1', skill_id: minutes.id }),
    await setDefault(owner, { project_id: 'p1', skill_id: null }),
    await setDefault(owner, { project_id: 'p1', skill_id: null }),
    await setDefault(member, { skill_id: minutes.id }),
    await setDefault(member, { skill_id: minutes.id }),
    await setDefault(member, { skill_id: null }),
    await setDefault(admin, { workspace: true, skill_id: reports.id }),
    await setDefault(admin, { workspace: true, skill_id: reports.id }),
    await setDefault(admin, { workspace: true, skill_id: null }),
  ]

  expect(responses.map((response) => response.status)).toEqual(
    Array(responses.length).fill(200),
  )
  expect((await skillLog()).slice(before)).toEqual([
    {
      action: 'skill.default.set',
      actor: 'u1',
      name: 'reports',
      level: 'project',
      project: 'Reports',
    },
    {
      action: 'skill.default.set',
      actor: 'u1',
      name: 'minutes',
      level: 'project',
      project: 'Reports',
    },
    {
      action: 'skill.default.clear',
      actor: 'u1',
      name: 'minutes',
      level: 'project',
      project: 'Reports',
    },
    {
      action: 'skill.default.set',
      actor: 'u2',
      name: 'minutes',
      level: 'user',
    },
    {
      action: 'skill.default.clear',
      actor: 'u2',
      name: 'minutes',
      level: 'user',
    },
    {
      action: 'skill.default.set',
      actor: 'u3',
      name: 'reports',
      level: 'workspace',
    },
    {
      action: 'skill.default.clear',
      actor: 'u3',
      name: 'reports',
      level: 'workspace',
    },
  ])
})

test('a refused default change adds no entry', async () => {
  const reports = await sharedSkill('reports')
  const privateOne = await publishSkillFolder(owner, folderNamed('drafts'))
  const before = (await skillLog()).length

  const responses = [
    await setDefault(member, { project_id: 'p1', skill_id: reports.id }),
    await setDefault(owner, { project_id: 'p1', skill_id: privateOne.id }),
    await setDefault(owner, { workspace: true, skill_id: reports.id }),
    await setDefault(admin, { workspace: true, skill_id: privateOne.id }),
  ]

  expect(responses.map((response) => response.status)).toEqual([
    403, 400, 403, 404,
  ])
  expect((await skillLog()).slice(before)).toEqual([])
})

test("a skill's sharing change is one entry from the CLI and from the web, and none when nothing changes or it is not a skill", async () => {
  const skill = await publishSkillFolder(owner, folderNamed('minutes'))
  sqliteRef
    .current!.prepare(
      "INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at) VALUES ('page1', 'ws1', 'u1', 'Notes.html', 'html_page', 'private', 'inbox-u1', ?, ?)",
    )
    .run(AT, AT)

  const responses = [
    await editVisibility(owner, skill.id, 'workspace'),
    await editVisibility(owner, skill.id, 'workspace'),
    await saveVisibility(owner, skill.id, 'private'),
    await editVisibility(member, skill.id, 'link'),
    await editVisibility(owner, 'page1', 'workspace'),
  ]

  expect(responses.map((response) => response.status)).toEqual([
    200, 200, 200, 404, 200,
  ])
  expect((await skillLog()).slice(1)).toEqual([
    {
      action: 'skill.visibility.change',
      actor: 'u1',
      name: 'minutes',
      from: 'private',
      to: 'workspace',
    },
    {
      action: 'skill.visibility.change',
      actor: 'u1',
      name: 'minutes',
      from: 'workspace',
      to: 'private',
    },
  ])
})
