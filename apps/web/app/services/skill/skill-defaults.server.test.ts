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
import { projectSkillChoices } from './skill-defaults.server'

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
    { id: everyone.id, name: 'everyone', membersCanOpen: true },
    { id: inProject.id, name: 'in-project', membersCanOpen: true },
    { id: mine.id, name: 'a-private-one', membersCanOpen: false },
    { id: elsewhere.id, name: 'b-other-project', membersCanOpen: false },
  ])
  expect(choices[0]?.description).toBe(
    "Writes the weekly report from the team's notes.",
  )
})
