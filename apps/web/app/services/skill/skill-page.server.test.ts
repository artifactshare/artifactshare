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
import { skillFileView, skillPageDetails } from './skill-page.server'
import { restoreSkillVersion } from './skill-restore.server'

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

const AT = '2026-01-01T00:00:00.000Z'
const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({ id: 'u2', email: 'u2@example.test' })
const admin = sessionUser({ id: 'u3', email: 'u3@example.test' })
const outsider = sessionUser({
  id: 'x1',
  email: 'x1@example.test',
  workspaceId: 'ws2',
})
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
    workspaceDefault: { canChange: false, isDefault: false },
    canChangeSource: false,
    copiedFrom: null,
    canCopy: true,
    canDelete: false,
    ownerSettings: null,
    maintainers: {
      owner: expect.objectContaining({ id: owner.id, kind: 'human' }),
      maintainers: [],
      canManage: false,
    },
    source: null,
    versions: {
      shown: [
        {
          id: skill.version_id,
          number: 1,
          current: true,
          publishedAt: expect.any(String),
          publishedBy: 'u1',
          commit: null,
          sameAs: null,
          sameAsCurrent: true,
        },
      ],
      total: 1,
    },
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

test('only the owner can change who uses the skill, never to a link, and the owner and admins can delete it', async () => {
  const skill = await workspaceSkill()
  const page = { id: skill.id, versionId: skill.version_id }

  const mine = await skillPageDetails(db, owner, page)
  expect(mine?.canDelete).toBe(true)
  expect(mine?.ownerSettings).toMatchObject({
    stored: { titleOverride: null, derivedTitle: null },
    availableVisibilities: ['private', 'workspace'],
    grants: [],
    owner: { id: owner.id },
  })
  expect(await skillPageDetails(db, admin, page)).toMatchObject({
    canDelete: true,
    ownerSettings: null,
  })
  expect(await skillPageDetails(db, member, page)).toMatchObject({
    canDelete: false,
    ownerSettings: null,
  })
})

test('opens every file of each version of a skill the person can use, and nothing for anyone else', async () => {
  const skill = await workspaceSkill()
  await publishSkillFolder(
    owner,
    { ...SKILL_FOLDER, 'references/format.md': '# Format\n\nTwo headings.\n' },
    { skill_id: skill.id },
  )

  expect(
    await skillFileView(db, member, skill.id, 'references/format.md', null),
  ).toEqual({
    skill: { id: skill.id, title: expect.any(String), official: null },
    version: { number: 2, current: true },
    files: [
      { path: '/SKILL.md', script: false },
      { path: '/references/format.md', script: false },
      { path: '/scripts/count_words.py', script: true },
      { path: '/scripts/fetch_rates.py', script: true },
    ],
    path: '/references/format.md',
    size: 24,
    content: { kind: 'text', text: '# Format\n\nTwo headings.\n' },
  })
  expect(
    await skillFileView(db, member, skill.id, '/references/format.md', 1),
  ).toMatchObject({
    version: { number: 1, current: false },
    content: { kind: 'text', text: '# Format\n\nOne heading per project.\n' },
  })
  expect(
    await skillFileView(db, member, skill.id, '/scripts/count_words.py', null),
  ).toMatchObject({ content: { kind: 'text' } })
  expect(
    await skillFileView(db, member, skill.id, 'missing.md', null),
  ).toBeNull()
  expect(await skillFileView(db, member, skill.id, 'SKILL.md', 9)).toBeNull()
  expect(
    await skillFileView(db, outsider, skill.id, 'SKILL.md', null),
  ).toBeNull()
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
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, checked_at, problem)
       VALUES (?, 'acme/skills', 'skills/weekly report', 'main', ?, ?, 'folder-not-found')`,
    )
    .run(skill.id, commit, AT)

  const details = await skillPageDetails(db, member, {
    id: skill.id,
    versionId: skill.version_id,
  })

  expect(details?.source).toEqual({
    label: 'github:acme/skills/skills/weekly report@main',
    name: {
      repository: 'acme/skills',
      path: 'skills/weekly report',
      ref: 'main',
      commit: false,
    },
    folderUrl:
      'https://github.com/acme/skills/tree/main/skills/weekly%20report',
    commit,
    commitUrl: `https://github.com/acme/skills/tree/${commit}/skills/weekly%20report`,
    checkedAt: AT,
    problem: 'folder-not-found',
    rolledBack: null,
    follows: true,
    newer: null,
  })
})

test('a rolled-back commit links to that commit and hides the follow problem', async () => {
  const skill = await workspaceSkill()
  const commit = 'a'.repeat(40)
  const rolledBack = 'c'.repeat(40)
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, checked_at, problem, rolled_back_commit)
       VALUES (?, 'acme/skills', 'notes', NULL, ?, ?, 'Scripts failed far more often.', ?)`,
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

test('lists the newest versions first and marks the current one, the commit each came from, and which share files', async () => {
  const skill = await workspaceSkill()
  const second = await publishSkillFolder(
    owner,
    { ...SKILL_FOLDER, 'references/format.md': '# Format\n\nTwo headings.\n' },
    { skill_id: skill.id },
  )
  const commit = 'b'.repeat(40)
  sqliteRef
    .current!.prepare(
      'UPDATE skill_versions SET source_url = ? WHERE version_id = ?',
    )
    .run(
      `https://github.com/acme/skills/tree/${commit}/notes`,
      second.version_id,
    )
  const restored = await restoreSkillVersion(db, owner, {
    skillId: skill.id,
    number: 1,
  })
  if (restored.kind !== 'ok') throw new Error(restored.kind)

  const details = await skillPageDetails(db, member, {
    id: skill.id,
    versionId: restored.versionId,
  })

  expect(
    details?.versions.shown.map(({ publishedAt: _, ...version }) => version),
  ).toEqual([
    {
      id: restored.versionId,
      number: 3,
      current: true,
      publishedBy: 'u1',
      commit: null,
      sameAs: 1,
      sameAsCurrent: true,
    },
    {
      id: second.version_id,
      number: 2,
      current: false,
      publishedBy: 'u1',
      commit,
      sameAs: null,
      sameAsCurrent: false,
    },
    {
      id: skill.version_id,
      number: 1,
      current: false,
      publishedBy: 'u1',
      commit: null,
      sameAs: null,
      sameAsCurrent: true,
    },
  ])
  expect(details?.versions.total).toBe(3)
})
