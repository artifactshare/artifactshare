import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillDefaultChainResponseSchema,
} from '@artifactshare/contract'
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
import { action as setDefaultAction } from './api.cli.skills.default'
import { loader } from './api.cli.skills.default.chain'

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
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

async function chainFor(user: SessionUser, projectId?: string) {
  const response = await loader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/default/chain${projectId ? `?project_id=${projectId}` : ''}`,
      user,
      authSource: 'bearer',
    }) as never,
  )
  return { status: response.status, body: await response.json() }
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

async function setDefault(body: { skill_id: string; project_id?: string }) {
  const response = await setDefaultAction(
    actionArgs({
      request: new Request(
        'https://artifactshare.test/api/cli/skills/default',
        { method: 'PUT', body: JSON.stringify(body) },
      ),
      user: owner,
      authSource: 'bearer',
    }) as never,
  )
  expect(response.status).toBe(200)
}

test('shows every level and the one that applies, for a project and outside it', async () => {
  const projectSkill = await workspaceSkill('project-style')
  const ownSkill = await workspaceSkill('own-style')
  await setDefault({ project_id: 'p1', skill_id: projectSkill.id })
  await setDefault({ skill_id: ownSkill.id })

  const inProject = await chainFor(owner, 'p1')
  expect(inProject.status).toBe(200)
  const body = SkillDefaultChainResponseSchema.parse(inProject.body)
  expect(body.destination).toEqual({ id: 'p1', name: 'Reports' })
  expect(body.project?.name).toBe('project-style')
  expect(body.user?.name).toBe('own-style')
  expect(body.workspace).toBeNull()
  expect(body.effective).toBe('project')

  const outside = SkillDefaultChainResponseSchema.parse(
    (await chainFor(owner)).body,
  )
  expect(outside.destination).toBeNull()
  expect(outside.project).toBeNull()
  expect(outside.effective).toBe('user')
})

test('a project the caller cannot see answers project-not-found', async () => {
  const response = await chainFor(outsider, 'p1')
  expect(response.status).toBe(404)
  expect(ApiErrorResponseSchema.parse(response.body).error.code).toBe(
    'not-found',
  )
  expect((await chainFor(owner, 'missing')).status).toBe(404)
})

test('a workspace without skills refuses', async () => {
  state.devFlags = ''
  const response = await chainFor(owner, 'p1')
  expect(response.status).toBe(403)
  expect(ApiErrorResponseSchema.parse(response.body).error.code).toBe(
    'feature-disabled',
  )
})
