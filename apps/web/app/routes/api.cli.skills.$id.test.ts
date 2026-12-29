import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  DownloadManifestResponseSchema,
  SkillGetResponseSchema,
  skillFolderSha256,
} from '@artifactshare/contract'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { z } from 'zod'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { SessionUser } from '~/lib/user'
import { agentAuthority, sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub } from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { loaderArgs } from '~/test/route-args'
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
import { loader as downloadLoader } from './api.cli.artifacts.$id.download'
import { loader as downloadFileLoader } from './api.cli.artifacts.$id.download.$'
import { loader as fileLoader } from './api.cli.skills.$id.files.$'
import { loader as getLoader } from './api.cli.skills.$id'

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({ id: 'u2', email: 'u2@example.test' })
const outsider = sessionUser({
  id: 'x1',
  email: 'x1@example.test',
  workspaceId: 'ws2',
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

function getSkill(
  user: SessionUser,
  id: string,
  query = '',
  cliAuthority: CliAuthority | null = null,
) {
  return getLoader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/${id}${query}`,
      params: { id },
      user,
      authSource: 'bearer',
      cliAuthority,
    }) as never,
  )
}

function readFile(user: SessionUser, id: string, path: string, query = '') {
  return fileLoader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/${id}/files/${path}${query}`,
      params: { id, '*': path },
      user,
      authSource: 'bearer',
    }) as never,
  )
}

async function errorCode(response: Response) {
  return ApiErrorResponseSchema.parse(await response.json()).error.code
}

function rows(query: string, ...params: string[]) {
  return sqliteRef.current!.prepare(query).all(...params)
}

function share(id: string, visibility: string, containerId?: string) {
  sqliteRef
    .current!.prepare(
      `UPDATE shareables SET visibility = ?, container_id = COALESCE(?, container_id) WHERE id = ?`,
    )
    .run(visibility, containerId ?? null, id)
}

const FILES_AS_CLI_0_25_AND_0_26_READ_THEM = z.array(
  z
    .object({
      script: z.object({ kind: z.string(), size: z.string() }).optional(),
    })
    .and(z.object({ script: z.literal(true).optional() })),
)

test('gets the current version with SKILL.md and every file, and records one read', async () => {
  const published = await publishSkillFolder(owner)

  const response = await getSkill(owner, published.id)

  expect(response.status).toBe(200)
  const body = SkillGetResponseSchema.parse(await response.json())
  expect(body).toMatchObject({
    id: published.id,
    name: 'weekly-report',
    description: "Writes the weekly report from the team's notes.",
    skill_md: SKILL_FOLDER['SKILL.md'],
    scripts_approved: true,
    version: {
      id: published.version_id,
      number: 1,
      folder_sha256: published.folder_sha256,
    },
  })
  expect(
    body.files.map((file) => [file.path, file.size, file.executable ?? null]),
  ).toEqual([
    ['/SKILL.md', SKILL_FOLDER['SKILL.md'].length, null],
    [
      '/references/format.md',
      SKILL_FOLDER['references/format.md'].length,
      null,
    ],
    [
      '/scripts/count_words.py',
      SKILL_FOLDER['scripts/count_words.py'].length,
      true,
    ],
    [
      '/scripts/fetch_rates.py',
      SKILL_FOLDER['scripts/fetch_rates.py'].length,
      true,
    ],
  ])
  expect(await skillFolderSha256(body.files)).toBe(body.version.folder_sha256)
  expect(FILES_AS_CLI_0_25_AND_0_26_READ_THEM.parse(body.files)).toHaveLength(4)
  expect(
    rows(
      'SELECT user_id, skill_shareable_id, version_id, surface, agent_profile_id FROM skill_reads',
    ),
  ).toEqual([
    {
      user_id: 'u1',
      skill_shareable_id: published.id,
      version_id: published.version_id,
      surface: 'cli',
      agent_profile_id: null,
    },
  ])
})

const FOLLOWING_AS_CLI_0_26_1_READS_IT = z.object({
  waiting_commit: z.string().nullable(),
  waiting_scripts: z.array(z.string()),
  rolled_back_commit: z.string().nullable(),
})

test('a skill that follows GitHub answers in the shape CLI 0.26.1 reads', async () => {
  const published = await publishSkillFolder(owner)
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, checked_at)
       VALUES (?, 'acme/skills', 'notes', NULL, ?, '2026-01-01T00:00:00.000Z')`,
    )
    .run(published.id, 'a'.repeat(40))

  const body = (await (await getSkill(owner, published.id)).json()) as {
    following: unknown
  }

  expect(FOLLOWING_AS_CLI_0_26_1_READS_IT.parse(body.following)).toEqual({
    waiting_commit: null,
    waiting_scripts: [],
    rolled_back_commit: null,
  })
})

test('gets an earlier version by number, and refuses a number the skill does not have', async () => {
  const first = await publishSkillFolder(owner)
  await publishSkillFolder(owner, {
    ...SKILL_FOLDER,
    'references/format.md': '# Format\n\nShorter.\n',
  })

  const earlier = SkillGetResponseSchema.parse(
    await (await getSkill(owner, first.id, '?version=1')).json(),
  )
  const file = await readFile(
    owner,
    first.id,
    'references/format.md',
    '?version=1',
  )
  const missing = await getSkill(owner, first.id, '?version=9')

  expect(earlier.version).toEqual({
    id: first.version_id,
    number: 1,
    folder_sha256: first.folder_sha256,
    source_url: null,
  })
  expect(await file.text()).toBe(SKILL_FOLDER['references/format.md'])
  expect(missing.status).toBe(404)
  expect(await errorCode(missing)).toBe('not-found')
})

test('reads one file of the skill without recording another read', async () => {
  const published = await publishSkillFolder(owner)

  const response = await readFile(owner, published.id, 'references/format.md')

  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/octet-stream')
  expect(await response.text()).toBe(SKILL_FOLDER['references/format.md'])
  expect(rows('SELECT id FROM skill_reads')).toEqual([])
})

test("serves a skill's scripts only to its own workspace", async () => {
  const published = await publishSkillFolder(owner)
  shareSkill(sqliteRef.current!, published.id)

  const outsiderGet = await getSkill(outsider, published.id)
  const outsiderReference = await readFile(
    outsider,
    published.id,
    'references/format.md',
  )
  const outsiderScript = await readFile(
    outsider,
    published.id,
    'scripts/count_words.py',
  )
  const memberScript = await readFile(
    member,
    published.id,
    'scripts/fetch_rates.py',
  )

  expect(outsiderGet.status).toBe(200)
  expect(SkillGetResponseSchema.parse(await outsiderGet.json())).toMatchObject({
    skill_md: SKILL_FOLDER['SKILL.md'],
    scripts_approved: false,
  })
  expect(outsiderReference.status).toBe(200)
  expect(outsiderScript.status).toBe(403)
  const refusal = ApiErrorResponseSchema.parse(await outsiderScript.json())
  expect(refusal.error.code).toBe('skill-not-approved')
  expect(refusal.error.message).toMatch(/Continue without the script/)
  expect(memberScript.status).toBe(200)
  expect(await memberScript.text()).toBe(SKILL_FOLDER['scripts/fetch_rates.py'])
})

test("a download leaves a skill's scripts out for another workspace", async () => {
  const published = await publishSkillFolder(owner)
  shareSkill(sqliteRef.current!, published.id)
  const manifestPaths = async (user: SessionUser) => {
    const response = await downloadLoader(
      loaderArgs({
        url: `https://artifactshare.test/api/cli/artifacts/${published.id}/download`,
        params: { id: published.id },
        user,
        authSource: 'bearer',
      }) as never,
    )
    return DownloadManifestResponseSchema.parse(
      await response.json(),
    ).files.map((file) => file.path)
  }
  const download = (user: SessionUser, path: string) =>
    downloadFileLoader(
      loaderArgs({
        url: `https://artifactshare.test/api/cli/artifacts/${published.id}/download/${path}`,
        params: { id: published.id, '*': path },
        user,
        authSource: 'bearer',
      }) as never,
    )

  const outsiderPaths = await manifestPaths(outsider)
  const memberPaths = await manifestPaths(member)
  const outsiderScript = await download(outsider, 'scripts/count_words.py')
  const outsiderReference = await download(outsider, 'references/format.md')
  const memberScript = await download(member, 'scripts/count_words.py')

  expect(outsiderPaths).toEqual(['/SKILL.md', '/references/format.md'])
  expect(memberPaths).toEqual([
    '/SKILL.md',
    '/references/format.md',
    '/scripts/count_words.py',
    '/scripts/fetch_rates.py',
  ])
  expect(outsiderScript.status).toBe(404)
  expect(outsiderReference.status).toBe(200)
  expect(memberScript.status).toBe(200)
  expect(await memberScript.text()).toBe(SKILL_FOLDER['scripts/count_words.py'])
})

test('tells a missing file apart from a stored file that no longer matches its hash', async () => {
  const published = await publishSkillFolder(owner)
  const [file] = rows(
    "SELECT r2_key FROM version_files WHERE path = '/references/format.md'",
  ) as Array<{ r2_key: string }>
  await state.bucket!.put(file!.r2_key, 'tampered')

  const missing = await readFile(owner, published.id, 'references/missing.md')
  const tampered = await readFile(owner, published.id, 'references/format.md')

  expect(missing.status).toBe(404)
  expect(await errorCode(missing)).toBe('skill-file-not-found')
  expect(tampered.status).toBe(409)
  expect(await errorCode(tampered)).toBe('skill-file-hash-mismatch')
})

test('answers not found for a skill the caller cannot open', async () => {
  const published = await publishSkillFolder(owner)

  const privateSkill = await getSkill(member, published.id)
  const unknown = await getSkill(owner, 'zzzzzzzzzz')

  expect(privateSkill.status).toBe(404)
  expect(unknown.status).toBe(404)
  expect(rows('SELECT id FROM skill_reads')).toEqual([])
})

test('lets an agent credential read a skill in its workspace project and records its profile', async () => {
  const published = await publishSkillFolder(owner)
  const agent = agentAuthority({ projectId: 'p1' })

  const inInbox = await getSkill(owner, published.id, '', agent)
  share(published.id, 'workspace', 'p1')
  const inProject = await getSkill(owner, published.id, '', agent)

  expect(inInbox.status).toBe(404)
  expect(inProject.status).toBe(200)
  expect(rows('SELECT agent_profile_id FROM skill_reads')).toEqual([
    { agent_profile_id: 'agent-1' },
  ])
})

test('answers feature_disabled while the workspace has skills off', async () => {
  const published = await publishSkillFolder(owner)
  state.devFlags = ''

  for (const response of [
    await getSkill(owner, published.id),
    await readFile(owner, published.id, 'SKILL.md'),
  ]) {
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('feature-disabled')
  }
})

test('skill get carbon before anyone added it adds the official skill on that read, records the read, and the next read reuses it', async () => {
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
  try {
    const first = await getSkill(owner, 'carbon', '?choice=chosen')
    expect(first.status).toBe(200)
    const body = SkillGetResponseSchema.parse(await first.json())
    expect(body).toMatchObject({ name: 'carbon' })
    expect(
      rows("SELECT id FROM shareables WHERE artifact_kind = 'skill'"),
    ).toEqual([{ id: body.id }])

    const fetches = gitHub.requests.length
    const again = await getSkill(member, 'carbon', '?choice=chosen')
    expect(again.status).toBe(200)
    expect(SkillGetResponseSchema.parse(await again.json()).id).toBe(body.id)
    expect(gitHub.requests).toHaveLength(fetches)
    expect(
      rows(
        'SELECT user_id, skill_shareable_id, surface FROM skill_reads ORDER BY user_id',
      ),
    ).toEqual([
      { user_id: 'u1', skill_shareable_id: body.id, surface: 'cli' },
      { user_id: 'u2', skill_shareable_id: body.id, surface: 'cli' },
    ])
  } finally {
    vi.unstubAllGlobals()
  }
})

test('skill get carbon from an agent credential adds nothing', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  try {
    const response = await getSkill(owner, 'carbon', '', agentAuthority())
    expect(response.status).toBe(404)
    expect(
      rows("SELECT id FROM shareables WHERE artifact_kind = 'skill'"),
    ).toEqual([])
  } finally {
    vi.unstubAllGlobals()
  }
})
