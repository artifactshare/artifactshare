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
import { projectSkillChoices, setDefaultSkill } from './skill-defaults.server'
import { workspaceSkillChoices } from './workspace-skill-settings.server'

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

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({
  id: 'u2',
  email: 'u2@example.test',
  hd: 'example.com',
  selfUploadEnabled: true,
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
      updated_at
    ) VALUES ('p2', 'ws1', 'project', NULL, 'u1', 'Other', '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z');
  `)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function named(name: string) {
  return {
    ...SKILL_FOLDER,
    'SKILL.md': SKILL_FOLDER['SKILL.md'].replace('weekly-report', name),
  }
}

test("offers the manager's skills, marking the ones the project's members cannot open", async () => {
  const inProject = await publishSkillFolder(owner, named('in-project'), {
    container_id: 'p1',
  })
  const everyone = await publishSkillFolder(owner, named('everyone'))
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
    )
    .run(everyone.id)
  const mine = await publishSkillFolder(owner, named('a-private-one'))
  const elsewhere = await publishSkillFolder(owner, named('b-other-project'), {
    container_id: 'p2',
  })
  await publishSkillFolder(member, named('members-own'))

  const choices = await projectSkillChoices(db, owner, 'p1')

  expect(
    choices.map(({ id, name, membersCanOpen }) => ({
      id,
      name,
      membersCanOpen,
    })),
  ).toEqual([
    { id: 'fluent', name: 'fluent', membersCanOpen: true },
    { id: 'carbon', name: 'carbon', membersCanOpen: true },
    { id: 'dads', name: 'dads', membersCanOpen: true },
    { id: everyone.id, name: 'everyone', membersCanOpen: true },
    { id: inProject.id, name: 'in-project', membersCanOpen: true },
    { id: mine.id, name: 'a-private-one', membersCanOpen: false },
    { id: elsewhere.id, name: 'b-other-project', membersCanOpen: false },
  ])
  expect(choices[3]?.description).toBe(
    "Writes the weekly report from the team's notes.",
  )
})

test('offers the official skills not yet in the workspace by name, so choosing one adds it', async () => {
  const carbon = await publishSkillFolder(owner, named('carbon'))
  sqliteRef
    .current!.prepare(
      `UPDATE skill_versions SET source_url = ? WHERE version_id =
        (SELECT current_version_id FROM shareables WHERE id = ?)`,
    )
    .run(
      `https://github.com/artifactshare/skills/tree/${'c'.repeat(40)}/skills/carbon`,
      carbon.id,
    )

  expect(
    (await projectSkillChoices(db, owner, 'p1')).map(
      ({ id, official, membersCanOpen }) => ({ id, official, membersCanOpen }),
    ),
  ).toEqual([
    { id: 'fluent', official: 'fluent', membersCanOpen: true },
    { id: 'dads', official: 'dads', membersCanOpen: true },
    { id: carbon.id, official: 'carbon', membersCanOpen: false },
  ])
  expect(
    await projectSkillChoices(db, { ...owner, selfUploadEnabled: false }, 'p1'),
  ).toEqual([expect.objectContaining({ id: carbon.id })])
})

test('offers the official skills first, Fluent 2, Carbon, then dads, ahead of the other skills', async () => {
  const add = async (name: string, official: boolean) => {
    const skill = await publishSkillFolder(owner, named(name))
    sqliteRef
      .current!.prepare(
        "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
      )
      .run(skill.id)
    if (official)
      sqliteRef
        .current!.prepare(
          `UPDATE skill_versions SET source_url = ? WHERE version_id =
            (SELECT current_version_id FROM shareables WHERE id = ?)`,
        )
        .run(
          `https://github.com/artifactshare/skills/tree/${'c'.repeat(40)}/skills/${name}`,
          skill.id,
        )
  }
  await add('aaa-team-notes', false)
  await add('carbon', true)
  await add('dads', true)
  await add('fluent', true)

  const shown = ['fluent', 'carbon', 'dads', 'aaa-team-notes']
  expect(
    (await projectSkillChoices(db, owner, 'p1')).map((choice) => choice.name),
  ).toEqual(shown)
  expect(
    (await workspaceSkillChoices(db, owner)).map((choice) => choice.name),
  ).toEqual(shown)
})

test('lets a personal workspace without a company domain choose the official skills for a project', async () => {
  const personal = sessionUser({ selfUploadEnabled: true })
  const carbon = await publishSkillFolder(personal, named('carbon'))
  sqliteRef
    .current!.prepare(
      `UPDATE skill_versions SET source_url = ? WHERE version_id =
        (SELECT current_version_id FROM shareables WHERE id = ?)`,
    )
    .run(
      `https://github.com/artifactshare/skills/tree/${'c'.repeat(40)}/skills/carbon`,
      carbon.id,
    )
  const mine = await publishSkillFolder(personal, named('a-private-one'))

  expect(
    (await projectSkillChoices(db, personal, 'p1')).map(
      ({ id, membersCanOpen }) => ({ id, membersCanOpen }),
    ),
  ).toEqual([
    { id: 'fluent', membersCanOpen: true },
    { id: carbon.id, membersCanOpen: true },
    { id: 'dads', membersCanOpen: true },
    { id: mine.id, membersCanOpen: false },
  ])
  expect(
    await setDefaultSkill(db, personal, {
      projectId: 'p1',
      skillId: carbon.id,
    }),
  ).toEqual({ kind: 'ok', skill: { id: carbon.id, name: 'carbon' } })
  expect(
    await setDefaultSkill(db, personal, { projectId: 'p1', skillId: mine.id }),
  ).toEqual({ kind: 'skill-not-shared-with-project' })
})
