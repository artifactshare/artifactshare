import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { publishSkillFolder, seedSkillWorkspaces } from '~/test/skill-fixtures'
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
import {
  skillDefaultChain,
  skillDefaultsByProject,
} from './skill-default-chain.server'
import { setDefaultSkill } from './skill-defaults.server'
import { chooseSkill } from './skill-read.server'
import { updateWorkspaceSkillSettings } from './workspace-skill-settings.server'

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
  fixture.sqlite.exec(`
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at, base_visibility
    ) VALUES ('p-secret', 'ws1', 'project', NULL, 'u1', 'Secret', '${AT}', '${AT}', 'private'),
             ('p2', 'ws1', 'project', NULL, 'u1', 'Plain', '${AT}', '${AT}', 'workspace');
  `)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function workspaceSkill(name: string, fields = {}) {
  const skill = await publishSkillFolder(
    owner,
    {
      'SKILL.md': `---\nname: ${name}\ndescription: Writes ${name}.\n---\n\n# ${name}\n`,
    },
    fields,
  )
  setVisibility(skill.id, 'workspace')
  return skill
}

function setVisibility(id: string, visibility: string) {
  sqliteRef
    .current!.prepare('UPDATE shareables SET visibility = ? WHERE id = ?')
    .run(visibility, id)
}

function viewer(user: SessionUser) {
  return { user, agent: null }
}

async function chosenSource(user: SessionUser, projectId: string | null) {
  const chosen = await chooseSkill(
    db,
    { user, surface: 'mcp', agent: null },
    { kind: 'default', projectId },
  )
  return chosen.kind === 'ok' ? chosen.source : chosen.kind
}

test('the project default wins over the poster’s, and the poster’s over the workspace’s', async () => {
  const house = await workspaceSkill('house')
  const minutes = await workspaceSkill('minutes')
  const proposal = await workspaceSkill('proposal')
  const ref = (skill: { id: string; name: string }) => ({
    id: skill.id,
    name: skill.name,
    title: skill.name,
  })

  expect(await skillDefaultChain(db, viewer(member), 'p1')).toEqual({
    project: null,
    user: null,
    workspace: null,
    effective: null,
  })

  await updateWorkspaceSkillSettings(db, admin, { defaultSkillId: house.id })
  expect(await skillDefaultChain(db, viewer(member), 'p1')).toMatchObject({
    workspace: ref(house),
    effective: 'workspace',
  })

  await setDefaultSkill(db, member, { projectId: null, skillId: minutes.id })
  expect(await skillDefaultChain(db, viewer(member), 'p1')).toMatchObject({
    user: ref(minutes),
    effective: 'user',
  })

  await setDefaultSkill(db, owner, { projectId: 'p1', skillId: proposal.id })
  expect(await skillDefaultChain(db, viewer(member), 'p1')).toEqual({
    project: ref(proposal),
    user: ref(minutes),
    workspace: ref(house),
    effective: 'project',
  })
  expect(await chosenSource(member, 'p1')).toBe('project')
  expect(await skillDefaultChain(db, viewer(member), 'p2')).toMatchObject({
    project: null,
    effective: 'user',
  })
  expect(await chosenSource(member, 'p2')).toBe('user')
  expect(await skillDefaultChain(db, viewer(member), null)).toMatchObject({
    project: null,
    effective: 'user',
  })
})

test('skips a default the viewer cannot open, the same way get_skill does', async () => {
  const house = await workspaceSkill('house')
  await updateWorkspaceSkillSettings(db, admin, { defaultSkillId: house.id })
  const proposal = await workspaceSkill('proposal')
  await setDefaultSkill(db, owner, { projectId: 'p1', skillId: proposal.id })
  const mine = await workspaceSkill('mine')
  await setDefaultSkill(db, member, { projectId: null, skillId: mine.id })

  setVisibility(proposal.id, 'private')
  setVisibility(mine.id, 'private')

  const forMember = await skillDefaultChain(db, viewer(member), 'p1')
  expect(forMember).toMatchObject({
    project: null,
    user: null,
    effective: 'workspace',
  })
  expect(await chosenSource(member, 'p1')).toBe('workspace')

  const forOwner = await skillDefaultChain(db, viewer(owner), 'p1')
  expect(forOwner?.effective).toBe('project')
  expect(await chosenSource(owner, 'p1')).toBe('project')
})

test('answers null for a project the viewer cannot see, like get_skill', async () => {
  expect(await skillDefaultChain(db, viewer(member), 'p-secret')).toBeNull()
  expect(await chosenSource(member, 'p-secret')).toBe('project-not-found')
  expect(await skillDefaultChain(db, viewer(member), 'missing')).toBeNull()
})

test('lists the defaults of the projects the viewer can see', async () => {
  const proposal = await workspaceSkill('proposal')
  for (const projectId of ['p1', 'p-secret'])
    await setDefaultSkill(db, owner, { projectId, skillId: proposal.id })

  const forMember = await skillDefaultsByProject(db, viewer(member))
  expect([...forMember.projects.keys()]).toEqual(['p1'])
  const forOwner = await skillDefaultsByProject(db, viewer(owner))
  expect([...forOwner.projects.keys()].sort()).toEqual(['p-secret', 'p1'])
})
