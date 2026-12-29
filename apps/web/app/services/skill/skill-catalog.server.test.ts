import type { DatabaseSync } from 'node:sqlite'
import { ArtifactUploadResponseSchema } from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SessionUser } from '~/lib/user'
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
import { action as uploadAction } from '~/routes/api.shareables.uploads'
import { setDefaultSkill } from './skill-defaults.server'
import { skillCatalog, skillCatalogDetail } from './skill-catalog.server'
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
const outsider = sessionUser({
  id: 'x1',
  email: 'x1@example.test',
  workspaceId: 'ws2',
  hd: 'example.org',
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
      updated_at, base_visibility
    ) VALUES ('p-secret', 'ws1', 'project', NULL, 'u1', 'Secret', '${AT}', '${AT}', 'private');
  `)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function folder(name: string, description = `Writes ${name}.`) {
  return {
    'SKILL.md': `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nStep one.\n`,
  }
}

function setVisibility(id: string, visibility: string) {
  sqliteRef
    .current!.prepare('UPDATE shareables SET visibility = ? WHERE id = ?')
    .run(visibility, id)
}

function viewer(user: SessionUser) {
  return { user, agent: null }
}

async function readSkill(user: SessionUser, skillId: string) {
  const response = await skillGetLoader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/${skillId}?choice=chosen`,
      params: { id: skillId },
      user,
      authSource: 'bearer',
      cliAuthority: { kind: 'unrestricted' },
    }) as never,
  )
  expect(response.status).toBe(200)
}

async function shareMade(
  user: SessionUser,
  visibility: 'workspace' | 'private',
  title: string,
) {
  const form = new FormData()
  form.append(
    'file',
    new File([`# ${title}\n\nDone.\n`], `${title}.md`, {
      type: 'text/markdown',
    }),
  )
  form.set('visibility', visibility)
  const response = await uploadAction(
    actionArgs({
      request: new Request(
        'https://artifactshare.test/api/shareables/uploads',
        { method: 'POST', body: form },
      ),
      user,
      authSource: 'bearer',
      cliAuthority: { kind: 'unrestricted' },
    }) as never,
  )
  expect(response.status).toBe(200)
  return ArtifactUploadResponseSchema.parse(await response.json())
}

test('lists only the skills the viewer can open, each with who can use it', async () => {
  const everyone = await publishSkillFolder(owner, folder('everyone'))
  setVisibility(everyone.id, 'workspace')
  await publishSkillFolder(owner, folder('reports'), {
    container_id: 'p1',
  })
  const secret = await publishSkillFolder(owner, folder('secret'), {
    container_id: 'p-secret',
  })
  const draft = await publishSkillFolder(owner, folder('draft'))
  const granted = await publishSkillFolder(owner, folder('granted'))
  sqliteRef
    .current!.prepare(
      "INSERT INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by) VALUES (?, 'u2@example.test', ?, 'u1')",
    )
    .run(granted.id, AT)
  await publishSkillFolder(outsider, folder('elsewhere'))

  const forMember = await skillCatalog(db, viewer(member))
  expect(
    forMember.skills.map(({ name, audience, mine }) => ({
      name,
      audience,
      mine,
    })),
  ).toEqual([
    { name: 'everyone', audience: { kind: 'workspace' }, mine: false },
    { name: 'granted', audience: { kind: 'people' }, mine: false },
    {
      name: 'reports',
      audience: { kind: 'project', project: { id: 'p1', name: 'Reports' } },
      mine: false,
    },
  ])

  const forOwner = await skillCatalog(db, viewer(owner))
  expect(forOwner.skills.map((skill) => skill.name)).toEqual([
    'draft',
    'everyone',
    'granted',
    'reports',
    'secret',
  ])
  const ownDraft = forOwner.skills.find((skill) => skill.id === draft.id)
  expect(ownDraft).toMatchObject({
    audience: { kind: 'only_owner', mine: true },
    mine: true,
    version: 1,
    hasScripts: false,
    madeCount: 0,
  })
  expect(
    forOwner.skills.find((skill) => skill.id === secret.id)?.audience,
  ).toEqual({ kind: 'project', project: { id: 'p-secret', name: 'Secret' } })
  expect((await skillCatalog(db, viewer(outsider))).skills).toHaveLength(1)
})

test('marks a skill that has scripts', async () => {
  const withScripts = await publishSkillFolder(owner, SKILL_FOLDER)
  const [entry] = (await skillCatalog(db, viewer(owner))).skills
  expect(entry).toMatchObject({ id: withScripts.id, hasScripts: true })
})

test('shows where each skill is a default, only for projects the viewer can see, and which default the viewer’s AI uses', async () => {
  const house = await publishSkillFolder(owner, folder('house-style'))
  setVisibility(house.id, 'workspace')
  const notes = await publishSkillFolder(owner, folder('notes'))
  setVisibility(notes.id, 'workspace')
  expect(
    (
      await updateWorkspaceSkillSettings(db, admin, {
        defaultSkillId: house.id,
      })
    ).kind,
  ).toBe('ok')
  for (const projectId of ['p1', 'p-secret'])
    await setDefaultSkill(db, owner, { projectId, skillId: notes.id })

  const before = await skillCatalog(db, viewer(member))
  expect(before.chain).toEqual({
    project: null,
    user: null,
    workspace: { id: house.id, name: 'house-style', title: 'house-style' },
    effective: 'workspace',
  })
  expect(
    before.skills.map(({ name, defaults }) => ({ name, defaults })),
  ).toEqual([
    { name: 'house-style', defaults: [{ kind: 'workspace' }] },
    {
      name: 'notes',
      defaults: [{ kind: 'project', project: { id: 'p1', name: 'Reports' } }],
    },
  ])

  await setDefaultSkill(db, member, { projectId: null, skillId: notes.id })
  const after = await skillCatalog(db, viewer(member))
  expect(after.chain.effective).toBe('user')
  expect(after.chain.user?.id).toBe(notes.id)
  expect(after.skills.find((skill) => skill.id === notes.id)?.defaults).toEqual(
    [
      { kind: 'user' },
      { kind: 'project', project: { id: 'p1', name: 'Reports' } },
    ],
  )
  expect(
    (await skillCatalog(db, viewer(owner))).skills.find(
      (skill) => skill.id === notes.id,
    )?.defaults,
  ).toEqual([
    { kind: 'project', project: { id: 'p1', name: 'Reports' } },
    { kind: 'project', project: { id: 'p-secret', name: 'Secret' } },
  ])
})

test('skips an own default the viewer can no longer open, as agents do', async () => {
  const house = await publishSkillFolder(owner, folder('house-style'))
  setVisibility(house.id, 'workspace')
  await updateWorkspaceSkillSettings(db, admin, { defaultSkillId: house.id })
  const gone = await publishSkillFolder(owner, folder('gone'))
  setVisibility(gone.id, 'workspace')
  await setDefaultSkill(db, member, { projectId: null, skillId: gone.id })
  setVisibility(gone.id, 'private')

  const { chain } = await skillCatalog(db, viewer(member))
  expect(chain).toMatchObject({ user: null, effective: 'workspace' })
})

test('counts and lists only the files made with the skill that the viewer can open', async () => {
  const notes = await publishSkillFolder(owner, folder('notes'))
  setVisibility(notes.id, 'workspace')
  await readSkill(owner, notes.id)
  const shared = await shareMade(owner, 'workspace', 'shared-minutes')
  await readSkill(owner, notes.id)
  await shareMade(owner, 'private', 'private-minutes')

  const forMember = await skillCatalogDetail(db, viewer(member), notes.id)
  expect(forMember?.skill.madeCount).toBe(1)
  expect(forMember?.made.map((made) => made.id)).toEqual([shared.id])
  expect(forMember?.made[0]).toMatchObject({
    title: 'shared-minutes',
    skillVersion: 1,
  })

  const forOwner = await skillCatalogDetail(db, viewer(owner), notes.id)
  expect(forOwner?.skill.madeCount).toBe(2)
  expect(forOwner?.made.map((made) => made.title)).toEqual([
    'private-minutes',
    'shared-minutes',
  ])
  expect(
    (await skillCatalog(db, viewer(member))).skills.find(
      (skill) => skill.id === notes.id,
    )?.madeCount,
  ).toBe(1)
})

test('a file moves to the skill its latest version followed, and stays after an edit without a skill', async () => {
  const wrong = await publishSkillFolder(owner, folder('wrong'))
  const right = await publishSkillFolder(owner, folder('right'))
  await readSkill(owner, wrong.id)
  const file = await shareMade(owner, 'workspace', 'minutes')
  const addVersion = (id: string, number: number, skillId: string | null) => {
    const sqlite = sqliteRef.current!
    sqlite.exec(`
      INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at, number)
      SELECT '${id}', shareable_id, artifact_kind, status, entrypoint_path, '${id}', size_bytes, sha256, created_by_id, created_at, published_at, ${number}
        FROM versions WHERE shareable_id = '${file.id}' AND number = 1;
      UPDATE shareables SET current_version_id = '${id}' WHERE id = '${file.id}';`)
    if (skillId !== null)
      sqlite.exec(`
        INSERT INTO version_skills (version_id, skill_shareable_id, skill_version_id, source)
        SELECT '${id}', id, current_version_id, 'read' FROM shareables WHERE id = '${skillId}';`)
  }
  const made = async (skillId: string) => {
    const detail = await skillCatalogDetail(db, viewer(owner), skillId)
    return [detail?.skill.madeCount, detail?.made.map(({ id }) => id)]
  }
  expect(await made(wrong.id)).toEqual([1, [file.id]])

  addVersion('v-right', 2, right.id)
  expect(await made(wrong.id)).toEqual([0, []])
  expect(await made(right.id)).toEqual([1, [file.id]])

  addVersion('v-edit', 3, null)
  expect(await made(right.id)).toEqual([1, [file.id]])
})

function readDaysAgo(userId: string, skillId: string, days: number) {
  const sqlite = sqliteRef.current!
  const { version } = sqlite
    .prepare(
      'SELECT current_version_id AS version FROM shareables WHERE id = ?',
    )
    .get(skillId) as { version: string }
  sqlite
    .prepare(
      "INSERT INTO skill_reads (id, user_id, skill_shareable_id, version_id, surface, read_at) VALUES (?, ?, ?, ?, 'cli', ?)",
    )
    .run(
      `read-${userId}-${skillId}-${days}`,
      userId,
      skillId,
      version,
      new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(),
    )
}

test('names who posted each skill and counts the people, not bots, who read it in the last 30 days', async () => {
  const notes = await publishSkillFolder(owner, folder('notes'))
  setVisibility(notes.id, 'workspace')
  const quiet = await publishSkillFolder(member, folder('quiet'))
  setVisibility(quiet.id, 'workspace')
  await readSkill(owner, notes.id)
  await readSkill(owner, notes.id)
  await readSkill(member, notes.id)
  readDaysAgo('u3', notes.id, 29)
  readDaysAgo('u3', quiet.id, 31)
  sqliteRef.current!.exec(`
    INSERT INTO users (id, email, name, created_at, updated_at, workspace_id, kind)
    VALUES ('b1', 'b1@example.test', 'Deploy', '${AT}', '${AT}', 'ws1', 'bot');
  `)
  readDaysAgo('b1', notes.id, 1)

  const forMember = await skillCatalog(db, viewer(member))
  expect(
    forMember.skills.map(({ name, ownerName, mine, recentUserCount }) => ({
      name,
      ownerName,
      mine,
      recentUserCount,
    })),
  ).toEqual([
    { name: 'notes', ownerName: 'u1', mine: false, recentUserCount: 3 },
    { name: 'quiet', ownerName: 'u2', mine: true, recentUserCount: 0 },
  ])

  readDaysAgo('u1', quiet.id, 1)
  const detail = await skillCatalogDetail(db, viewer(owner), quiet.id)
  expect(detail?.skill).toMatchObject({
    ownerName: 'u2',
    mine: false,
    recentUserCount: 1,
  })
})

test('gives the SKILL.md body without its frontmatter, and nothing for a skill the viewer cannot open', async () => {
  const draft = await publishSkillFolder(owner, folder('draft'))
  const detail = await skillCatalogDetail(db, viewer(owner), draft.id)
  expect(detail?.skillMd).toEqual({
    text: '# draft\n\nStep one.',
    truncated: false,
  })
  expect(await skillCatalogDetail(db, viewer(member), draft.id)).toBeNull()
})
