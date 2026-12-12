import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub, type FakeGitHubRepository } from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { actionArgs, loaderArgs } from '~/test/route-args'
import { seedSkillWorkspaces } from '~/test/skill-fixtures'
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

const COMMIT = 'a'.repeat(40)
const SOURCE = 'https://github.com/acme/skills/tree/main/skills/minutes'
const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })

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

function submit(fields: Record<string, string>) {
  const body = formOf(fields)
  return action(
    actionArgs({
      user: owner,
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

async function check(source: string) {
  const response = await loader(
    loaderArgs({
      user: owner,
      url: `https://artifactshare.test/api/skills/source-check?${new URLSearchParams({ source })}`,
    }) as never,
  )
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return await response.json()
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
    },
    followsByDefault: true,
    projects: [{ id: 'p1', name: 'Reports' }],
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
