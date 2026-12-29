import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub, type FakeGitHubRepository } from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { actionArgs, loaderArgs } from '~/test/route-args'
import { seedSkillWorkspaces } from '~/test/skill-fixtures'
import { skillPostedCookie } from '~/lib/skill-posted-notice.server'
import type { SkillSourceCheck } from '~/lib/skill-source-form'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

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
import { loader } from '../api.skills.source-check'
import { action } from './skills'
import { loader as detailLoader } from './skills.$id'

const COMMIT = 'a'.repeat(40)
const MINUTES = {
  repository: 'acme/skills',
  path: 'skills/minutes',
  ref: 'main',
  commit: false,
}
const SOURCE = 'https://github.com/acme/skills/tree/main/skills/minutes'
const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({
  id: 'u2',
  email: 'u2@example.test',
  name: 'Sato',
  hd: 'example.com',
  selfUploadEnabled: true,
})

let repository: FakeGitHubRepository

beforeEach(() => {
  const fixture = createMigratedInMemoryDb()
  sqliteRef.current = fixture.sqlite
  state.bucket = r2OnMemory()
  state.devFlags = 'skills'
  seedSkillWorkspaces(fixture.sqlite)
  repository = {
    head: COMMIT,
    refs: { 'refs/heads/main': COMMIT },
    commits: {
      [COMMIT]: [
        { path: 'README.md', content: '# Skills\n' },
        {
          path: 'skills/minutes/SKILL.md',
          content:
            '---\nname: minutes\ndescription: Puts decisions and to-dos first.\n---\n# Minutes\n',
        },
        { path: 'skills/minutes/references/example.md', content: '# Ex\n' },
        { path: 'skills/minutes/scripts/todo.py', content: 'print(1)\n' },
        { path: 'skills/broken/SKILL.md', content: '# no frontmatter\n' },
      ],
    },
  }
  vi.stubGlobal('fetch', fakeGitHub({ 'acme/skills': repository }).fetcher)
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function formOf(fields: Record<string, string>) {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.append(name, value)
  return body
}

function submit(fields: Record<string, string>, user = owner) {
  const body = formOf(fields)
  return action(
    actionArgs({
      user,
      request: new Request('https://artifactshare.test/skills', {
        method: 'POST',
        body,
      }),
    }) as never,
  )
}

async function thrown(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    if (error instanceof Response) return error
    throw error
  }
  throw new Error('expected a response to be thrown')
}

async function check(source: string, user = owner) {
  const response = await loader(
    loaderArgs({
      user,
      url: `https://artifactshare.test/api/skills/source-check?${new URLSearchParams({ source })}`,
    }) as never,
  )
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return await response.json()
}

async function found(source: string, user = owner) {
  const answer = (await check(source, user)) as SkillSourceCheck
  if (!answer.ok) throw new Error(`the check refused ${source}`)
  return answer
}

function rows(query: string) {
  return sqliteRef.current!.prepare(query).all()
}

test('posting publishes the folder only for the poster, pinned as chosen, and opens the skill', async () => {
  const response = await thrown(() =>
    submit({
      intent: 'publish-skill-source',
      source: SOURCE,
      follow: 'pin',
      projectId: '',
    }),
  )
  expect(response.status).toBe(302)
  const [skill] = rows(
    "SELECT id, visibility FROM shareables WHERE artifact_kind = 'skill'",
  ) as Array<{ id: string; visibility: string }>
  expect(response.headers.get('location')).toBe(`/skills/${skill!.id}`)
  expect(skill!.visibility).toBe('private')
  expect(rows('SELECT repository, path, follows FROM skill_sources')).toEqual([
    { repository: 'acme/skills', path: 'skills/minutes', follows: 0 },
  ])
})

const publish = (fields: Record<string, string>) =>
  submit({ intent: 'publish-skill-source', ...fields })

async function reply(run: Promise<unknown>) {
  const answer = (await run) as { data: unknown; init: { status: number } }
  return { status: answer.init.status, body: answer.data }
}

test('posting keeps the poster on the form, with the reason on the field it belongs to, when the server refuses', async () => {
  expect(await reply(publish({ source: '  ' }))).toEqual({
    status: 400,
    body: {
      intent: 'publish',
      result: expect.objectContaining({
        error: {
          formErrors: null,
          fieldErrors: { source: ['skills.publish.github.required'] },
        },
      }),
    },
  })
  expect(
    await reply(publish({ source: 'https://example.com/acme/skills' })),
  ).toMatchObject({
    status: 400,
    body: {
      result: {
        error: {
          fieldErrors: { source: ['skills.publish.problem.invalidSource'] },
        },
      },
    },
  })
  expect(
    await reply(
      publish({ source: 'https://github.com/acme/skills/blob/main/README.md' }),
    ),
  ).toMatchObject({
    status: 400,
    body: {
      result: {
        error: {
          fieldErrors: { source: ['skills.publish.problem.notSkillFile'] },
        },
      },
    },
  })
  expect(
    await reply(
      publish({
        source: 'https://github.com/acme/skills/tree/main/skills/broken',
      }),
    ),
  ).toMatchObject({
    status: 400,
    body: {
      result: {
        error: {
          fieldErrors: {
            source: ['skills.publish.problem.skillMdFrontmatter'],
          },
        },
      },
    },
  })
  expect(
    await reply(publish({ source: SOURCE, projectId: 'not-a-project' })),
  ).toMatchObject({
    status: 400,
    body: {
      result: {
        error: {
          fieldErrors: {
            projectId: ['skills.publish.problem.invalidContainer'],
          },
        },
      },
    },
  })
  expect(
    rows("SELECT id FROM shareables WHERE artifact_kind = 'skill'"),
  ).toEqual([])
})

test('posting answers a refusal that is not about a field as a problem of the whole form', async () => {
  expect(
    await reply(
      action(
        actionArgs({
          user: { ...owner, selfUploadEnabled: false },
          request: new Request('https://artifactshare.test/skills', {
            method: 'POST',
            body: formOf({ intent: 'publish-skill-source', source: SOURCE }),
          }),
        }) as never,
      ),
    ),
  ).toEqual({
    status: 403,
    body: { ok: false, code: 'self-upload-disabled', intent: 'publish' },
  })
})

test('posting without a choice follows the folder as the workspace does by default', async () => {
  const response = await thrown(() => publish({ source: SOURCE }))
  expect(response.status).toBe(302)
  expect(rows('SELECT follows FROM skill_sources')).toEqual([{ follows: 1 }])
})

test('the check reads the skill in a GitHub folder without publishing it, and lists where it can go', async () => {
  expect(await check(SOURCE)).toEqual({
    ok: true,
    skill: {
      name: 'minutes',
      description: 'Puts decisions and to-dos first.',
      fileCount: 3,
      scriptCount: 1,
      source: MINUTES,
    },
    followsByDefault: true,
    projects: [{ id: 'p1', name: 'Reports' }],
    existing: {},
  })
  expect(
    await check(
      'https://github.com/acme/skills/blob/main/skills/minutes/SKILL.md',
    ),
  ).toMatchObject({ ok: true, skill: { name: 'minutes' } })
  expect(
    await check('github.com/acme/skills/tree/main/skills/minutes'),
  ).toMatchObject({ ok: true, skill: { name: 'minutes' } })
  expect(rows('SELECT shareable_id FROM skill_sources')).toEqual([])
  expect(
    rows("SELECT id FROM shareables WHERE artifact_kind = 'skill'"),
  ).toEqual([])
})

test('the check names what is wrong with a source as a problem the page can word', async () => {
  repository.commits[COMMIT]!.push(
    { path: 'skills/plain/notes.md', content: '# Notes\n' },
    {
      path: 'skills/badname/SKILL.md',
      content: '---\nname: Bad Name\ndescription: Notes.\n---\n',
    },
    {
      path: 'skills/nodescription/SKILL.md',
      content: '---\nname: notes\n---\n',
    },
  )
  const problems = {
    'https://example.com/acme/skills': 'invalid-source',
    [`https://github.com/acme/skills/tree/main/${'x'.repeat(2048)}`]:
      'invalid-source',
    'https://github.com/acme/missing/tree/main/skills':
      'repository-unavailable',
    'https://github.com/acme/skills/tree/nope/skills/minutes': 'ref-not-found',
    'https://github.com/acme/skills/tree/main/skills/none': 'folder-not-found',
    'https://github.com/acme/skills/tree/main/skills/plain': 'skill-md-missing',
    'https://github.com/acme/skills/tree/main/skills/broken':
      'skill-md-frontmatter',
    'https://github.com/acme/skills/tree/main/skills/badname': 'skill-md-name',
    'https://github.com/acme/skills/tree/main/skills/nodescription':
      'skill-md-description',
  }
  for (const [source, problem] of Object.entries(problems))
    expect(await check(source), source).toEqual({ ok: false, problem })
})

test('the check is not found where skills are off', async () => {
  state.devFlags = ''
  expect((await thrown(() => check(SOURCE))).status).toBe(404)
})

const NEWER = 'b'.repeat(40)
const INTENT = { intent: 'publish-skill-source' }

function changeTheSkill() {
  repository.commits[NEWER] = repository.commits[COMMIT]!.map((file) =>
    file.path === 'skills/minutes/references/example.md'
      ? { ...file, content: '# Example, revised\n' }
      : file,
  )
  repository.refs['refs/heads/main'] = NEWER
  repository.head = NEWER
}

async function postedAt(fields: Record<string, string>, user = owner) {
  const response = await thrown(() =>
    submit({ ...INTENT, source: SOURCE, ...fields }, user),
  )
  expect(response.status).toBe(302)
  return {
    location: response.headers.get('location'),
    cookie: response.headers.get('set-cookie')?.split(';')[0] ?? null,
  }
}

function skillIds() {
  return (
    rows(
      "SELECT id FROM shareables WHERE artifact_kind = 'skill' ORDER BY created_at, id",
    ) as Array<{ id: string }>
  ).map((row) => row.id)
}

function execute(query: string, ...values: string[]) {
  sqliteRef.current!.prepare(query).run(...values)
}

const nothingThere = { own: null, moved: null, blocked: null, separate: [] }

test('the check says the poster already posted the skill there, whether its files and source differ, and how it follows', async () => {
  await postedAt({ follow: 'pin' })
  const [id] = skillIds()
  const own = {
    id,
    version: 1,
    updatedAt: expect.any(String),
    sameFiles: true,
    source: MINUTES,
    sourceChanges: false,
    follows: false,
  }
  expect((await found(SOURCE)).existing).toEqual({
    '': { ...nothingThere, own },
  })

  const atCommit = await found(
    `https://github.com/acme/skills/tree/${COMMIT}/skills/minutes`,
  )
  expect(atCommit.skill.source).toEqual({
    ...MINUTES,
    ref: 'aaaaaaa',
    commit: true,
  })
  expect(atCommit.existing['']?.own).toEqual({ ...own, sourceChanges: true })

  changeTheSkill()
  expect((await found(SOURCE)).existing['']?.own).toEqual({
    ...own,
    sameFiles: false,
  })
  expect(skillIds()).toEqual([id])
})

async function shownAfterPost(id: string, cookie: string | null, user = owner) {
  const page = await detailLoader(
    loaderArgs({
      user,
      params: { id },
      request: new Request(`https://artifactshare.test/skills/${id}`, {
        headers: cookie ? { Cookie: cookie } : {},
      }),
    }) as never,
  )
  return {
    posted: page.data.posted,
    cleared: page.init?.headers
      ? new Headers(page.init.headers).get('set-cookie')
      : null,
  }
}

test('posting tells the skill page once whether it made the skill, added a version, switched the source, or found the same files', async () => {
  const created = await postedAt({})
  const [id] = skillIds()
  expect(created.location).toBe(`/skills/${id}`)
  expect(await shownAfterPost(id!, created.cookie)).toEqual({
    posted: { kind: 'created' },
    cleared: expect.stringMatching(/^skill-posted=;.*Max-Age=0/u),
  })
  expect(await shownAfterPost(id!, null)).toEqual({
    posted: null,
    cleared: null,
  })

  expect(
    (await shownAfterPost(id!, (await postedAt({})).cookie)).posted,
  ).toEqual({ kind: 'same' })
  const switched = await postedAt({
    source: `https://github.com/acme/skills/tree/${COMMIT}/skills/minutes`,
  })
  expect((await shownAfterPost(id!, switched.cookie)).posted).toEqual({
    kind: 'source',
  })
  changeTheSkill()
  const version = await postedAt({})
  expect(version.location).toBe(`/skills/${id}`)
  expect((await shownAfterPost(id!, version.cookie)).posted).toEqual({
    kind: 'version',
    number: 2,
  })
  expect(skillIds()).toEqual([id])

  shareWithWorkspace(id!)
  expect((await shownAfterPost(id!, version.cookie, member)).posted).toBeNull()
  expect(
    (
      await shownAfterPost(
        id!,
        await skillPostedCookie(id!, {
          created: false,
          changed: true,
          number: 1,
        }),
      )
    ).posted,
  ).toBeNull()
  expect(
    (await shownAfterPost(id!, forgedCookie({ skillId: id, posted: 'v2x' })))
      .posted,
  ).toBeNull()
  const other = await shownAfterPost(
    'another',
    forgedCookie({ skillId: id, posted: 'new' }),
  ).catch((response: Response) => response.status)
  expect(other).toBe(404)
})

function forgedCookie(value: unknown) {
  return `skill-posted=${btoa(JSON.stringify(value))}`
}

function shareWithWorkspace(id: string) {
  execute("UPDATE shareables SET visibility = 'workspace' WHERE id = ?", id)
}

test('the check names the same-named skills of others the poster can see in a project, and posting there makes a separate skill', async () => {
  await postedAt({ projectId: 'p1' }, member)
  const [theirs] = skillIds()
  expect((await found(SOURCE)).existing).toEqual({
    p1: {
      ...nothingThere,
      separate: [{ id: theirs, ownerName: 'u2', mine: false }],
    },
  })

  await postedAt({ projectId: 'p1' })
  const [, mine] = skillIds()
  expect(mine).toBeDefined()
  expect((await found(SOURCE)).existing.p1).toEqual({
    ...nothingThere,
    own: expect.objectContaining({ id: mine, version: 1, sameFiles: true }),
    separate: [{ id: theirs, ownerName: 'u2', mine: false }],
  })

  execute("UPDATE shareables SET visibility = 'private' WHERE id = ?", theirs!)
  expect((await found(SOURCE)).existing.p1?.separate).toEqual([])
})

test('the check leaves out same-named skills in places the poster cannot post to: a view-only project, an archived project, and another member’s own files', async () => {
  await postedAt({ projectId: 'p1' })
  const [theirs] = skillIds()
  const reported = {
    p1: {
      ...nothingThere,
      separate: [{ id: theirs, ownerName: 'u1', mine: false }],
    },
  }
  expect((await found(SOURCE, member)).existing).toEqual(reported)

  execute(
    "UPDATE artifact_containers SET workspace_default_role = 'viewer' WHERE id = 'p1'",
  )
  const viewOnly = await found(SOURCE, member)
  expect(viewOnly.projects).toEqual([])
  expect(viewOnly.existing).toEqual({})
  execute(
    "UPDATE artifact_containers SET workspace_default_role = 'contributor' WHERE id = 'p1'",
  )
  expect((await found(SOURCE, member)).existing).toEqual(reported)

  execute(
    "UPDATE artifact_containers SET archived_at = '2026-06-01T00:00:00.000Z' WHERE id = 'p1'",
  )
  expect((await found(SOURCE, member)).existing).toEqual({})
  execute("UPDATE artifact_containers SET archived_at = NULL WHERE id = 'p1'")
  expect((await found(SOURCE, member)).existing).toEqual(reported)

  execute(
    "UPDATE shareables SET container_id = 'inbox-u1', visibility = 'workspace' WHERE id = ?",
    theirs!,
  )
  expect((await found(SOURCE)).existing['']?.separate).toEqual([
    { id: theirs, ownerName: 'u1', mine: true },
  ])
  expect((await shownAfterPost(theirs!, null, member)).posted).toBeNull()
  expect((await found(SOURCE, member)).existing).toEqual({})
})

test('the check says when the poster moved the skill away from where it would go, and posting there is refused for that reason', async () => {
  await postedAt({})
  const [id] = skillIds()
  execute(
    "UPDATE shareables SET container_id = 'p1', visibility = 'project' WHERE id = ?",
    id!,
  )
  expect((await found(SOURCE)).existing).toEqual({
    '': {
      ...nothingThere,
      moved: { id, to: { kind: 'project', id: 'p1', name: 'Reports' } },
    },
    p1: {
      ...nothingThere,
      separate: [{ id, ownerName: 'u1', mine: true }],
    },
  })
  expect(await reply(publish({ source: SOURCE }))).toEqual({
    status: 409,
    body: { ok: false, code: 'key-target-moved', intent: 'publish' },
  })
  expect(skillIds()).toEqual([id])
})

test('the check says posting there is refused when the poster’s skill of that name now belongs to someone else, without calling it theirs', async () => {
  await postedAt({})
  const [id] = skillIds()
  expect((await found(SOURCE)).existing['']?.blocked).toBeNull()
  execute("UPDATE shareables SET owner_user_id = 'u2' WHERE id = ?", id!)
  shareWithWorkspace(id!)
  expect((await found(SOURCE)).existing).toEqual({
    '': {
      ...nothingThere,
      blocked: 'key-target-moved',
      separate: [{ id, ownerName: 'u2', mine: false }],
    },
  })
  expect(await reply(publish({ source: SOURCE }))).toEqual({
    status: 409,
    body: { ok: false, code: 'key-target-moved', intent: 'publish' },
  })
  expect(skillIds()).toEqual([id])
})

test('the check says posting there is refused when a file that is not a skill has the name, and the post is refused the same way', async () => {
  await postedAt({})
  const [id] = skillIds()
  expect((await found(SOURCE)).existing['']).toEqual({
    ...nothingThere,
    own: expect.objectContaining({ id }),
  })
  execute("UPDATE shareables SET artifact_kind = 'html_page' WHERE id = ?", id!)
  expect((await found(SOURCE)).existing).toEqual({
    '': { ...nothingThere, blocked: 'key-kind-mismatch' },
  })
  expect((await found(SOURCE)).existing.p1).toBeUndefined()
  expect(await reply(publish({ source: SOURCE }))).toEqual({
    status: 409,
    body: { ok: false, code: 'key-kind-mismatch', intent: 'publish' },
  })
  expect(
    rows("SELECT id FROM shareables WHERE artifact_kind = 'skill'"),
  ).toEqual([])
})

test('the check does not create the poster’s own place to look there', async () => {
  sqliteRef.current!.exec(
    "DELETE FROM artifact_containers WHERE id = 'inbox-u1'",
  )
  expect((await found(SOURCE)).existing).toEqual({})
  expect(
    rows(
      "SELECT id FROM artifact_containers WHERE kind = 'inbox' AND owner_user_id = 'u1'",
    ),
  ).toEqual([])
})
