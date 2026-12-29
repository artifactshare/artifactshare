import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { actionArgs, loaderArgs } from '~/test/route-args'
import { publishSkillFolder, seedSkillWorkspaces } from '~/test/skill-fixtures'
import { fakeGitHub } from '~/test/github-fixtures'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import type { Kysely } from 'kysely'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({
  bucket: null as R2Bucket | null,
  devFlags: 'skills',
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
import { setDefaultSkill } from '~/services/skill/skill-defaults.server'
import { updateWorkspaceSkillSettings } from '~/services/skill/workspace-skill-settings.server'
import { action, loader } from './skills'
import {
  action as workspaceAction,
  loader as workspaceLoader,
} from './workspace-skills'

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
  state.devFlags = 'skills'
  seedSkillWorkspaces(fixture.sqlite)
  fixture.sqlite.exec(`
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at, base_visibility, workspace_default_role
    ) VALUES ('p2', 'ws1', 'project', NULL, 'u1', 'Plain', '${AT}', '${AT}', 'workspace', 'contributor');
    UPDATE artifact_containers SET workspace_default_role = 'contributor' WHERE id = 'p1';
  `)
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function workspaceSkill(name: string, title = name) {
  const skill = await publishSkillFolder(owner, {
    'SKILL.md': `---\nname: ${name}\ndescription: Writes ${name}.\n---\n\n# ${name}\n`,
  })
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'workspace', title_override = ? WHERE id = ?",
    )
    .run(title, skill.id)
  return skill
}

function post(path: string, user = member, fields: Record<string, string>) {
  return actionArgs({
    user,
    request: new Request(`https://artifactshare.test/settings/${path}`, {
      method: 'POST',
      body: new URLSearchParams(fields),
    }),
  })
}

async function myPage(user = member) {
  return await loader(
    loaderArgs({ user, url: 'https://artifactshare.test/settings/skills' }),
  )
}

test('shows, for each destination, the skill that applies and the level that decides it', async () => {
  const house = await workspaceSkill('house', '社内標準')
  const minutes = await workspaceSkill('minutes', '議事録')
  const proposal = await workspaceSkill('proposal', '提案書')
  await updateWorkspaceSkillSettings(db, admin, { defaultSkillId: house.id })
  await setDefaultSkill(db, owner, { projectId: 'p1', skillId: proposal.id })

  const before = await myPage()
  expect(before.selected).toBe('none')
  expect(before.workspace?.title).toBe('社内標準')
  expect(before.choices.map((choice) => choice.title).sort()).toEqual(
    ['提案書', '社内標準', '議事録'].sort(),
  )
  const rows = (page: Awaited<ReturnType<typeof myPage>>) =>
    page.destinations.map((row) => [
      row.project?.name ?? null,
      row.skill?.title ?? null,
      row.level,
    ])
  expect(rows(before)).toEqual(
    expect.arrayContaining([
      ['Reports', '提案書', 'project'],
      ['Plain', '社内標準', 'workspace'],
      [null, '社内標準', 'workspace'],
    ]),
  )
  expect(before.destinations.at(-1)?.project).toBeNull()

  const saved = await action(
    post('skills', member, {
      intent: 'set-my-default-skill',
      skillId: minutes.id,
    }),
  )
  expect(saved).toMatchObject({
    data: { ok: true, intent: 'set-my-default-skill', code: 'saved' },
  })
  const after = await myPage()
  expect(after.selected).toBe(minutes.id)
  expect(rows(after)).toEqual(
    expect.arrayContaining([
      ['Reports', '提案書', 'project'],
      ['Plain', '議事録', 'user'],
      [null, '議事録', 'user'],
    ]),
  )

  await action(
    post('skills', member, { intent: 'set-my-default-skill', skillId: 'none' }),
  )
  expect((await myPage()).selected).toBe('none')
})

test('makes an official skill the default, adding it to the workspace only once', async () => {
  const commit = 'c'.repeat(40)
  const gitHub = fakeGitHub({
    'artifactshare/skills': {
      head: commit,
      refs: { 'refs/heads/main': commit },
      commits: {
        [commit]: [
          {
            path: 'skills/carbon/SKILL.md',
            content:
              '---\nname: carbon\ndescription: Carbon look.\n---\n\n# Carbon\n',
          },
        ],
      },
    },
  })
  vi.stubGlobal('fetch', gitHub.fetcher)
  const choose = () =>
    action(
      post('skills', member, {
        intent: 'set-my-default-skill',
        skillId: 'carbon',
      }),
    )

  const before = await myPage()
  expect(before.officials.map((official) => official.value)).toEqual([
    'fluent',
    'carbon',
    'dads',
  ])
  expect(before.choices).toEqual([])
  expect(
    sqliteRef
      .current!.prepare(
        "SELECT count(*) AS n FROM shareables WHERE artifact_kind = 'skill'",
      )
      .get(),
  ).toEqual({ n: 0 })

  expect(await choose()).toMatchObject({ data: { ok: true, code: 'saved' } })
  const after = await myPage()
  expect(after.selected).toBe('carbon')
  expect(after.choices).toEqual([])
  expect(after.destinations.at(-1)?.level).toBe('user')
  const fetches = gitHub.requests.length

  await choose()
  expect(gitHub.requests).toHaveLength(fetches)
  expect(
    sqliteRef
      .current!.prepare(
        "SELECT count(*) AS n FROM shareables WHERE artifact_kind = 'skill'",
      )
      .get(),
  ).toEqual({ n: 1 })

  const blocked = sessionUser({
    id: 'u3',
    email: 'u3@example.test',
    hd: 'example.com',
    selfUploadEnabled: false,
  })
  expect(
    (await myPage(blocked)).officials.map(({ value, canChoose }) => [
      value,
      canChoose,
    ]),
  ).toEqual([
    ['fluent', false],
    ['carbon', true],
    ['dads', false],
  ])
  expect(
    await action(
      post('skills', blocked, {
        intent: 'set-my-default-skill',
        skillId: 'carbon',
      }),
    ),
  ).toMatchObject({ data: { ok: true, code: 'saved' } })
  expect(gitHub.requests).toHaveLength(fetches)
})

test('shows official skills to every member, and refuses to add one where the workspace cannot add skills', async () => {
  const blocked = sessionUser({
    id: 'u2',
    email: 'u2@example.test',
    hd: 'example.com',
    selfUploadEnabled: false,
  })
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  expect(
    (await myPage(blocked)).officials.map(({ value, canChoose }) => [
      value,
      canChoose,
    ]),
  ).toEqual([
    ['fluent', false],
    ['carbon', false],
    ['dads', false],
  ])
  expect(
    await action(
      post('skills', blocked, {
        intent: 'set-my-default-skill',
        skillId: 'dads',
      }),
    ),
  ).toMatchObject({
    data: {
      result: {
        error: {
          fieldErrors: {
            skillId: ['settings.mySkill.error.officialNotAllowed'],
          },
        },
      },
    },
    init: { status: 400 },
  })
})

test('refuses a skill the member cannot open as their default', async () => {
  const secret = await publishSkillFolder(owner, {
    'SKILL.md': '---\nname: secret\ndescription: Hidden.\n---\n\n# secret\n',
  })
  const result = await action(
    post('skills', member, {
      intent: 'set-my-default-skill',
      skillId: secret.id,
    }),
  )
  expect(result).toMatchObject({
    data: {
      intent: 'set-my-default-skill',
      result: {
        error: {
          fieldErrors: { skillId: ['settings.skills.notFound'] },
        },
        targetValue: { skillId: '' },
      },
    },
    init: { status: 400 },
  })
  expect((await myPage()).selected).toBe('none')
})

test('asks for a skill when none is chosen, and refuses an unknown intent', async () => {
  const minutes = await workspaceSkill('minutes')
  await setDefaultSkill(db, member, { projectId: null, skillId: minutes.id })

  expect(
    await action(
      post('skills', member, { intent: 'set-my-default-skill', skillId: '' }),
    ),
  ).toMatchObject({
    data: {
      intent: 'set-my-default-skill',
      result: {
        error: { fieldErrors: { skillId: ['settings.skills.required'] } },
      },
    },
    init: { status: 400 },
  })
  expect(
    await action(post('skills', member, { intent: 'other', skillId: 'none' })),
  ).toMatchObject({
    data: { ok: false, code: 'invalid', intent: 'other' },
    init: { status: 400 },
  })
  expect((await myPage()).selected).toBe(minutes.id)
})

test('both pages are not found while skills are off for the workspace', async () => {
  state.devFlags = ''
  await expect(myPage()).rejects.toMatchObject({ status: 404 })
  await expect(
    workspaceLoader(
      loaderArgs({
        user: admin,
        url: 'https://artifactshare.test/settings/workspace-skills',
      }),
    ),
  ).rejects.toMatchObject({ status: 404 })
  await expect(
    action(
      post('skills', member, {
        intent: 'set-my-default-skill',
        skillId: 'none',
      }),
    ),
  ).rejects.toMatchObject({ status: 404 })
  state.devFlags = 'skills'
  await expect(myPage()).resolves.toMatchObject({ selected: 'none' })
})

test('only owners and admins change the workspace default, and the page says how many members it reaches', async () => {
  const house = await workspaceSkill('house')
  const minutes = await workspaceSkill('minutes')
  await setDefaultSkill(db, owner, { projectId: null, skillId: minutes.id })

  const fields = {
    intent: 'update-skill-settings',
    defaultSkillId: house.id,
    followSources: 'off',
  }
  expect(
    await workspaceAction(post('workspace-skills', member, fields)),
  ).toMatchObject({
    data: { ok: false, intent: 'update-skill-settings', code: 'forbidden' },
    init: { status: 403 },
  })
  expect(
    await workspaceAction(post('workspace-skills', admin, fields)),
  ).toMatchObject({
    data: { ok: true, intent: 'update-skill-settings', code: 'skills-saved' },
  })

  const page = await workspaceLoader(
    loaderArgs({
      user: member,
      url: 'https://artifactshare.test/settings/workspace-skills',
    }),
  )
  expect(page).toMatchObject({
    defaultSkillId: house.id,
    followSources: false,
    fallbackCount: 2,
  })
})

test('a workspace default the admin cannot open, or a missing one, is reported on the skill field', async () => {
  const draft = await publishSkillFolder(owner, {
    'SKILL.md': '---\nname: draft\ndescription: Draft.\n---\n\n# draft\n',
  })
  const fields = (defaultSkillId: string) => ({
    intent: 'update-skill-settings',
    defaultSkillId,
    followSources: 'on',
  })
  expect(
    await workspaceAction(post('workspace-skills', admin, fields(draft.id))),
  ).toMatchObject({
    data: {
      intent: 'update-skill-settings',
      result: {
        error: {
          fieldErrors: { defaultSkillId: ['settings.skills.notFound'] },
        },
        targetValue: { defaultSkillId: '', followSources: 'on' },
      },
    },
    init: { status: 400 },
  })
  expect(
    await workspaceAction(post('workspace-skills', admin, fields(''))),
  ).toMatchObject({
    data: {
      result: {
        error: {
          fieldErrors: { defaultSkillId: ['settings.skills.required'] },
        },
      },
    },
    init: { status: 400 },
  })
  expect(
    await workspaceAction(
      post('workspace-skills', admin, { ...fields('none'), intent: 'other' }),
    ),
  ).toMatchObject({
    data: { ok: false, code: 'invalid', intent: 'other' },
    init: { status: 400 },
  })
  const page = await workspaceLoader(
    loaderArgs({
      user: admin,
      url: 'https://artifactshare.test/settings/workspace-skills',
    }),
  )
  expect(page).toMatchObject({ defaultSkillId: null })
})
