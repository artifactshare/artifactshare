import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillDefaultResponseSchema,
  SkillDefaultSetResponseSchema,
} from '@artifactshare/contract'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { SessionUser } from '~/lib/user'
import { agentAuthority, sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub } from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { actionArgs, loaderArgs } from '~/test/route-args'
import {
  SKILL_FOLDER,
  publishSkillFolder,
  seedSkillWorkspaces,
  shareSkill,
} from '~/test/skill-fixtures'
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
import { loader as projectsLoader } from './api.cli.projects'
import { action, loader } from './api.cli.skills.default'

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({ id: 'u2', email: 'u2@example.test' })
const admin = sessionUser({ id: 'u3', email: 'u3@example.test' })
const outsider = sessionUser({
  id: 'x1',
  email: 'x1@example.test',
  workspaceId: 'ws2',
  hd: 'example.org',
  selfUploadEnabled: true,
})

beforeEach(() => {
  const { sqlite } = createMigratedInMemoryDb()
  sqliteRef.current = sqlite
  state.devFlags = 'skills'
  state.bucket = r2OnMemory()
  seedSkillWorkspaces(sqlite)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function resolveDefault(user: SessionUser, projectId?: string) {
  const response = await loader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/default${projectId ? `?project_id=${projectId}` : ''}`,
      user,
      authSource: 'bearer',
    }) as never,
  )
  return { status: response.status, body: await response.json() }
}

function setDefault(
  user: SessionUser,
  body: { skill_id: string | null; project_id?: string },
  cliAuthority: CliAuthority | null = null,
  waitUntil: (promise: Promise<unknown>) => void = () => {},
) {
  return action(
    actionArgs({
      request: new Request(
        'https://artifactshare.test/api/cli/skills/default',
        {
          method: 'PUT',
          body: JSON.stringify(body),
        },
      ),
      user,
      authSource: 'bearer',
      cliAuthority,
      ctx: { waitUntil },
    }) as never,
  )
}

async function errorCode(response: Response) {
  return ApiErrorResponseSchema.parse(await response.json()).error.code
}

function readCount() {
  return (
    sqliteRef
      .current!.prepare('SELECT COUNT(*) AS n FROM skill_reads')
      .get() as {
      n: number
    }
  ).n
}

async function workspaceSkill(name: string) {
  const published = await publishSkillFolder(owner, {
    ...SKILL_FOLDER,
    'SKILL.md': SKILL_FOLDER['SKILL.md'].replace('weekly-report', name),
  })
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
    )
    .run(published.id)
  return published
}

test('answers no skill and no candidates before any skill exists', async () => {
  expect(await resolveDefault(owner, 'p1')).toEqual({
    status: 200,
    body: { source: null, skill: null, candidates: [], more_candidates: false },
  })
})

test('a workspace without skills answers that there is no skill, so the agent writes as usual', async () => {
  await workspaceSkill('house-style')
  state.devFlags = ''

  expect(await resolveDefault(owner, 'p1')).toEqual({
    status: 200,
    body: { source: null, skill: null },
  })
})

test("a project's default wins over the user's own, which applies everywhere else; resolving records no read", async () => {
  const projectSkill = await workspaceSkill('project-style')
  const ownSkill = await workspaceSkill('own-style')

  const setProject = await setDefault(owner, {
    project_id: 'p1',
    skill_id: projectSkill.id,
  })
  const setOwn = await setDefault(member, { skill_id: ownSkill.id })

  expect(SkillDefaultSetResponseSchema.parse(await setProject.json())).toEqual({
    project_id: 'p1',
    skill: { id: projectSkill.id, name: 'project-style' },
  })
  expect(SkillDefaultSetResponseSchema.parse(await setOwn.json())).toEqual({
    project_id: null,
    skill: { id: ownSkill.id, name: 'own-style' },
  })
  const inProject = SkillDefaultResponseSchema.parse(
    (await resolveDefault(member, 'p1')).body,
  )
  const elsewhere = SkillDefaultResponseSchema.parse(
    (await resolveDefault(member)).body,
  )
  expect(inProject).toEqual({
    source: 'project',
    skill: { id: projectSkill.id, name: 'project-style' },
  })
  expect(elsewhere).toEqual({
    source: 'user',
    skill: { id: ownSkill.id, name: 'own-style' },
  })
  expect(readCount()).toBe(0)
})

function makePrivate(skillId: string) {
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'private' WHERE id = ?",
    )
    .run(skillId)
}

test("a project's default must be a skill the project's members can open", async () => {
  const inMyFiles = await publishSkillFolder(owner)
  const inProject = await publishSkillFolder(owner, SKILL_FOLDER, {
    container_id: 'p1',
  })

  const refused = await setDefault(owner, {
    project_id: 'p1',
    skill_id: inMyFiles.id,
  })
  const ownDefault = await setDefault(owner, { skill_id: inMyFiles.id })
  const accepted = await setDefault(owner, {
    project_id: 'p1',
    skill_id: inProject.id,
  })

  expect(refused.status).toBe(400)
  expect(await errorCode(refused)).toBe('skill-not-shared-with-project')
  expect(ownDefault.status).toBe(200)
  expect(accepted.status).toBe(200)
  expect(
    SkillDefaultResponseSchema.parse((await resolveDefault(member, 'p1')).body),
  ).toEqual({
    source: 'project',
    skill: { id: inProject.id, name: 'weekly-report' },
  })
})

test("a skill shared with another project cannot be this project's default", async () => {
  sqliteRef.current!.exec(`
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('p2', 'ws1', 'project', NULL, 'u1', 'Other', '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z');
  `)
  const inOtherProject = await publishSkillFolder(owner, SKILL_FOLDER, {
    container_id: 'p2',
  })

  const response = await setDefault(owner, {
    project_id: 'p1',
    skill_id: inOtherProject.id,
  })

  expect(response.status).toBe(400)
  expect(await errorCode(response)).toBe('skill-not-shared-with-project')
})

test("falls back to the user's default when the project's default is a skill they cannot open", async () => {
  const hidden = await workspaceSkill('project-style')
  const ownSkill = await workspaceSkill('own-style')
  await setDefault(owner, { project_id: 'p1', skill_id: hidden.id })
  await setDefault(member, { skill_id: ownSkill.id })
  makePrivate(hidden.id)

  const resolved = SkillDefaultResponseSchema.parse(
    (await resolveDefault(member, 'p1')).body,
  )

  expect(resolved).toEqual({
    source: 'user',
    skill: { id: ownSkill.id, name: 'own-style' },
  })
})

test("only the project's managers or a workspace admin set its default", async () => {
  const skill = await workspaceSkill('project-style')

  const byMember = await setDefault(member, {
    project_id: 'p1',
    skill_id: skill.id,
  })
  const byAdmin = await setDefault(admin, {
    project_id: 'p1',
    skill_id: skill.id,
  })

  expect(byMember.status).toBe(403)
  expect(await errorCode(byMember)).toBe('forbidden')
  expect(byAdmin.status).toBe(200)
})

test('clears a default with a null skill', async () => {
  const skill = await workspaceSkill('project-style')
  await setDefault(owner, { project_id: 'p1', skill_id: skill.id })
  await setDefault(owner, { skill_id: skill.id })

  await setDefault(owner, { project_id: 'p1', skill_id: null })
  const cleared = await setDefault(owner, { skill_id: null })

  expect(SkillDefaultSetResponseSchema.parse(await cleared.json())).toEqual({
    project_id: null,
    skill: null,
  })
  expect(await resolveDefault(owner, 'p1')).toMatchObject({
    status: 200,
    body: { source: null, skill: null },
  })
})

test('refuses a skill from another workspace, an unknown skill, and an unknown project', async () => {
  const foreign = await publishSkillFolder(outsider)
  shareSkill(sqliteRef.current!, foreign.id, ['u1@example.test'])
  const skill = await workspaceSkill('project-style')

  const otherWorkspace = await setDefault(owner, { skill_id: foreign.id })
  const unknownProject = await setDefault(owner, {
    project_id: 'nope',
    skill_id: skill.id,
  })
  const unknownSkill = await setDefault(owner, { skill_id: 'zzzzzzzzzz' })
  const resolveUnknown = await resolveDefault(owner, 'nope')

  expect(otherWorkspace.status).toBe(400)
  expect(await errorCode(otherWorkspace)).toBe('skill-not-in-workspace')
  expect(unknownProject.status).toBe(404)
  expect(unknownSkill.status).toBe(404)
  expect(resolveUnknown.status).toBe(404)
})

test('an agent credential cannot set a default', async () => {
  const response = await setDefault(owner, { skill_id: null }, agentAuthority())

  expect(response.status).toBe(403)
  expect(await errorCode(response)).toBe('scope-denied')
})

test("projects lists each project's default skill the caller can open, only while skills are on", async () => {
  const hidden = await workspaceSkill('weekly-report')
  await setDefault(owner, { project_id: 'p1', skill_id: hidden.id })
  makePrivate(hidden.id)
  const listProjects = async (user: SessionUser) => {
    const response = await projectsLoader(
      loaderArgs({
        url: 'https://artifactshare.test/api/cli/projects',
        user,
        authSource: 'bearer',
      }) as never,
    )
    return ((await response.json()) as { projects: unknown[] }).projects
  }

  const asOwner = await listProjects(owner)
  const asMember = await listProjects(member)
  state.devFlags = ''
  const flagOff = await listProjects(owner)

  expect(asOwner).toEqual([
    expect.objectContaining({
      id: 'p1',
      default_skill: { id: hidden.id, name: 'weekly-report' },
    }),
  ])
  expect(asMember).toEqual([
    expect.objectContaining({ id: 'p1', default_skill: null }),
  ])
  expect(flagOff[0]).not.toHaveProperty('default_skill')
})

async function resolveWithWorkspace(user: SessionUser) {
  const response = await loader(
    loaderArgs({
      url: 'https://artifactshare.test/api/cli/skills/default?workspace_default=1',
      user,
      authSource: 'bearer',
    }) as never,
  )
  return { status: response.status, body: await response.json() }
}

function setWorkspaceDefault(user: SessionUser, skillId: string | null) {
  return action(
    actionArgs({
      request: new Request(
        'https://artifactshare.test/api/cli/skills/default',
        {
          method: 'PUT',
          body: JSON.stringify({ workspace: true, skill_id: skillId }),
        },
      ),
      user,
      authSource: 'bearer',
    }) as never,
  )
}

test("a workspace admin sets the workspace's default, which applies after the project's and the member's own", async () => {
  const shared = await workspaceSkill('house-style')
  const own = await workspaceSkill('own-style')

  const byMember = await setWorkspaceDefault(member, shared.id)
  const byAdmin = await setWorkspaceDefault(admin, shared.id)
  const memberDefault = await resolveWithWorkspace(member)
  await setDefault(member, { skill_id: own.id })
  const afterOwn = await resolveWithWorkspace(member)

  expect(byMember.status).toBe(403)
  expect(SkillDefaultSetResponseSchema.parse(await byAdmin.json())).toEqual({
    project_id: null,
    workspace: true,
    skill: { id: shared.id, name: 'house-style' },
  })
  expect(memberDefault.body).toMatchObject({
    source: 'workspace',
    skill: { id: shared.id, name: 'house-style' },
  })
  expect(afterOwn.body).toMatchObject({
    source: 'user',
    skill: { id: own.id },
  })
})

test('a CLI that does not ask for the workspace default gets the candidates instead', async () => {
  const shared = await workspaceSkill('house-style')
  await setWorkspaceDefault(admin, shared.id)

  const old = await resolveDefault(member)

  expect(SkillDefaultResponseSchema.parse(old.body)).toEqual({
    source: null,
    skill: null,
    candidates: [
      {
        id: shared.id,
        name: 'house-style',
        title: 'house-style',
        description: "Writes the weekly report from the team's notes.",
      },
    ],
    more_candidates: false,
  })
})

test("only a skill shared with the whole workspace can be the workspace's default", async () => {
  const published = await publishSkillFolder(owner, SKILL_FOLDER)
  sqliteRef
    .current!.prepare(
      "UPDATE workspace_members SET role = 'admin' WHERE user_id = 'u1'",
    )
    .run()

  const response = await setWorkspaceDefault(owner, published.id)

  expect(response.status).toBe(400)
  expect(await errorCode(response)).toBe('skill-not-shared-with-workspace')
})

const CARBON_COMMIT = 'c'.repeat(40)

function officialGitHub() {
  return fakeGitHub({
    'artifactshare/skills': {
      head: CARBON_COMMIT,
      refs: { 'refs/heads/main': CARBON_COMMIT },
      commits: {
        [CARBON_COMMIT]: [
          {
            path: 'skills/carbon/SKILL.md',
            content:
              '---\nname: carbon\ndescription: Carbon look.\n---\n\n# Carbon\n',
          },
        ],
      },
    },
  })
}

function officialSkillRows() {
  return sqliteRef
    .current!.prepare(
      "SELECT id, visibility FROM shareables WHERE artifact_kind = 'skill'",
    )
    .all()
}

test('making an official skill a default by its id adds it once, shared with the workspace, and the next member reuses it', async () => {
  const gitHub = officialGitHub()
  vi.stubGlobal('fetch', gitHub.fetcher)
  try {
    const first = await setDefault(owner, { skill_id: 'carbon' })
    expect(first.status).toBe(200)
    const [added] = officialSkillRows() as { id: string }[]
    expect(officialSkillRows()).toEqual([
      { id: added?.id, visibility: 'workspace' },
    ])
    expect(SkillDefaultSetResponseSchema.parse(await first.json())).toEqual(
      expect.objectContaining({
        skill: expect.objectContaining({ id: added?.id }),
      }),
    )

    const fetches = gitHub.requests.length
    const second = await setDefault(member, { skill_id: 'carbon' })
    expect(second.status).toBe(200)
    expect(gitHub.requests).toHaveLength(fetches)
    expect(officialSkillRows()).toHaveLength(1)
    expect(
      (await resolveDefault(member)).body as { skill: { id: string } },
    ).toMatchObject({ skill: { id: added?.id } })
  } finally {
    vi.unstubAllGlobals()
  }
})

test('a member of a workspace that cannot add skills is told so when no one has added the official skill yet', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  try {
    const response = await setDefault(member, { skill_id: 'carbon' })
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('self-upload-disabled')
    expect(officialSkillRows()).toEqual([])
  } finally {
    vi.unstubAllGlobals()
  }
})

test('making an official skill a default finishes even when the person leaves the page before the answer', async () => {
  vi.stubGlobal('fetch', officialGitHub().fetcher)
  try {
    const kept: Promise<unknown>[] = []
    void setDefault(owner, { skill_id: 'carbon' }, null, (promise) =>
      kept.push(promise),
    )
    await vi.waitFor(() => expect(kept.length).toBeGreaterThan(0))
    await Promise.all(kept)
    const [added] = officialSkillRows() as { id: string }[]
    expect(added).toBeDefined()
    expect(
      (await resolveDefault(owner)).body as { skill: { id: string } },
    ).toMatchObject({ skill: { id: added?.id } })
  } finally {
    vi.unstubAllGlobals()
  }
})

test('when GitHub cannot be read, making an official skill a default says the source is unavailable and adds nothing', async () => {
  vi.stubGlobal('fetch', async () => new Response('busy', { status: 503 }))
  try {
    const response = await setDefault(owner, { skill_id: 'carbon' })
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('source-unavailable')
    expect(officialSkillRows()).toEqual([])
    expect((await resolveDefault(owner)).body).toMatchObject({ skill: null })
  } finally {
    vi.unstubAllGlobals()
  }
})
