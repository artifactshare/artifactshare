import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import {
  SKILL_FOLDER,
  publishSkillFolder,
  seedSkillWorkspaces,
} from '~/test/skill-fixtures'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import { setDefaultSkill } from './skill-defaults.server'
import { skillPageDetails } from './skill-page.server'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({ bucket: null as R2Bucket | null }))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      APP_ENV: 'development',
      DB: createD1MockFromSqliteRef(sqliteRef),
      DEV_FLAGS: 'skills',
      get BUCKET() {
        return state.bucket
      },
    },
  }
})

const AT = '2026-01-01T00:00:00.000Z'
const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({ id: 'u2', email: 'u2@example.test' })
let db: Kysely<DB>

beforeEach(() => {
  const fixture = createMigratedInMemoryDb()
  sqliteRef.current = fixture.sqlite
  db = fixture.db as Kysely<DB>
  state.bucket = r2OnMemory()
  seedSkillWorkspaces(fixture.sqlite)
  fixture.sqlite.exec(`
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at, base_visibility
    ) VALUES
      ('p-secret', 'ws1', 'project', NULL, 'u1', 'Secret', '${AT}', '${AT}', 'private'),
      ('p-old', 'ws1', 'project', NULL, 'u1', 'Old', '${AT}', '${AT}', 'workspace');
  `)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function workspaceSkill() {
  const published = await publishSkillFolder(owner, SKILL_FOLDER)
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
    )
    .run(published.id)
  return published
}

test('shows the version, every file marked as a script or not, and the projects that use the skill as default', async () => {
  const skill = await workspaceSkill()
  for (const projectId of ['p1', 'p-secret', 'p-old'])
    await setDefaultSkill(db, owner, { projectId, skillId: skill.id })
  sqliteRef
    .current!.prepare(
      "UPDATE artifact_containers SET archived_at = ? WHERE id = 'p-old'",
    )
    .run(AT)

  const details = await skillPageDetails(db, member, {
    id: skill.id,
    versionId: skill.version_id,
  })

  expect(details).toEqual({
    name: 'weekly-report',
    description: "Writes the weekly report from the team's notes.",
    version: 1,
    files: [
      { path: '/SKILL.md', script: false },
      { path: '/references/format.md', script: false },
      { path: '/scripts/count_words.py', script: true },
      { path: '/scripts/fetch_rates.py', script: true },
    ],
    defaultFor: [{ id: 'p1', name: 'Reports' }],
    myDefault: false,
    source: null,
  })
  expect(
    (
      await skillPageDetails(db, owner, {
        id: skill.id,
        versionId: skill.version_id,
      })
    )?.defaultFor,
  ).toEqual([
    { id: 'p1', name: 'Reports' },
    { id: 'p-secret', name: 'Secret' },
  ])
})

test('tells each person whether the skill is their own default', async () => {
  const skill = await workspaceSkill()
  await setDefaultSkill(db, member, { projectId: null, skillId: skill.id })
  const page = { id: skill.id, versionId: skill.version_id }

  expect((await skillPageDetails(db, member, page))?.myDefault).toBe(true)
  expect((await skillPageDetails(db, owner, page))?.myDefault).toBe(false)
})

test('shows the GitHub folder the skill follows, the commit it is on, and the last check', async () => {
  const skill = await workspaceSkill()
  const commit = 'a'.repeat(40)
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, follower_id, checked_at, problem)
       VALUES (?, 'acme/skills', 'skills/weekly report', 'main', ?, 'u1', ?, 'The repository has no files in that folder.')`,
    )
    .run(skill.id, commit, AT)

  const details = await skillPageDetails(db, member, {
    id: skill.id,
    versionId: skill.version_id,
  })

  expect(details?.source).toEqual({
    label: 'github:acme/skills/skills/weekly report@main',
    folderUrl:
      'https://github.com/acme/skills/tree/main/skills/weekly%20report',
    commit,
    commitUrl: `https://github.com/acme/skills/tree/${commit}/skills/weekly%20report`,
    checkedAt: AT,
    problem: 'The repository has no files in that folder.',
    waiting: null,
    rolledBack: null,
  })
})

test('shows a commit that waits because it changes scripts, and whether this person can bring it in', async () => {
  const skill = await workspaceSkill()
  const commit = 'a'.repeat(40)
  const waiting = 'b'.repeat(40)
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, follower_id, checked_at, waiting_commit, waiting_scripts)
       VALUES (?, 'acme/skills', 'notes', NULL, ?, 'u1', ?, ?, '["/scripts/count_words.py"]')`,
    )
    .run(skill.id, commit, AT, waiting)
  const page = { id: skill.id, versionId: skill.version_id }

  expect((await skillPageDetails(db, owner, page))?.source?.waiting).toEqual({
    commit: waiting,
    changesUrl: `https://github.com/acme/skills/compare/${commit}...${waiting}`,
    scripts: ['/scripts/count_words.py'],
    canBringIn: true,
  })
})

test('a rolled-back commit links to that commit and hides the follow problem', async () => {
  const skill = await workspaceSkill()
  const commit = 'a'.repeat(40)
  const rolledBack = 'c'.repeat(40)
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, follower_id, checked_at, problem, rolled_back_commit)
       VALUES (?, 'acme/skills', 'notes', NULL, ?, 'u1', ?, 'Scripts failed far more often.', ?)`,
    )
    .run(skill.id, commit, AT, rolledBack)
  const page = { id: skill.id, versionId: skill.version_id }

  expect((await skillPageDetails(db, owner, page))?.source).toMatchObject({
    problem: null,
    rolledBack: {
      commit: rolledBack,
      commitUrl: `https://github.com/acme/skills/commit/${rolledBack}`,
    },
  })
})
