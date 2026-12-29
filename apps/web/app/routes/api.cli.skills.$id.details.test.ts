import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillShowResponseSchema,
} from '@artifactshare/contract'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { loaderArgs } from '~/test/route-args'
import {
  SKILL_FOLDER,
  publishSkillFolder,
  seedSkillWorkspaces,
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
import { loader } from './api.cli.skills.$id.details'

const AT = '2026-01-01T00:00:00.000Z'
const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({ id: 'u2', email: 'u2@example.test' })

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

function show(user: SessionUser, id: string) {
  return loader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/${id}/details`,
      params: { id },
      user,
      authSource: 'bearer',
      cliAuthority: { kind: 'unrestricted' },
    }) as never,
  )
}

test('describes a skill with what to tell the AI, where it is a default, and who can use it', async () => {
  const skill = await publishSkillFolder(owner, SKILL_FOLDER, {
    container_id: 'p1',
  })
  sqliteRef
    .current!.prepare(
      "INSERT INTO project_default_skills (project_container_id, skill_shareable_id, set_by_id, set_at) VALUES ('p1', ?, 'u1', ?)",
    )
    .run(skill.id, AT)

  const response = await show(member, skill.id)

  expect(response.status).toBe(200)
  const body = SkillShowResponseSchema.parse(await response.json())
  expect(body.skill).toMatchObject({
    id: skill.id,
    audience: { kind: 'project', project: { id: 'p1', name: 'Reports' } },
    defaults: [{ kind: 'project', project: { id: 'p1', name: 'Reports' } }],
    has_scripts: true,
  })
  expect(body.asks).toEqual([
    {
      prompt: 'Use the weekly-report skill to make <what you need> as HTML',
      when: 'Anywhere: naming the skill makes your AI use it even where it is not the default.',
    },
    {
      prompt: 'Make <what you need> as HTML',
      when: 'When you post to the project "Reports", whose default is this skill.',
    },
  ])
  expect(body.made).toEqual([])
})

test('answers not found for a skill the viewer cannot open, and while the flag is off', async () => {
  const skill = await publishSkillFolder(owner, SKILL_FOLDER)

  const hidden = await show(member, skill.id)
  expect(hidden.status).toBe(404)
  expect(ApiErrorResponseSchema.parse(await hidden.json()).error.code).toBe(
    'not-found',
  )
  expect((await show(owner, skill.id)).status).toBe(200)

  state.devFlags = ''
  expect((await show(owner, skill.id)).status).toBe(403)
})
