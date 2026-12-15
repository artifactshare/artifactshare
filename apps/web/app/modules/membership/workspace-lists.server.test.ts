import { expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('~/lib/hosts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  shareableUrl: (origin: string, id: string) => `${origin}/a/${id}`,
}))

import type { ResourceTemplate } from '@modelcontextprotocol/server'
import { sql, type Kysely } from 'kysely'
import type { SessionUser } from '~/lib/user'
import {
  anonymousLinkAllowedSql,
  canListSql,
  canOpenSql,
  workspaceAccessRevokedSql,
  authorizeAgentArtifactRead,
} from '~/modules/access'
import {
  CONTAINERS,
  NOW,
  describeCase,
  seedAccessMatrix,
  seedSkillTwins,
} from '~/test/access-matrix-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { listAgentReadableArtifacts } from '~/services/cli/cli-artifacts.server'
import { resolveCliCandidates } from '~/services/cli/cli-resolve.server'
import { listFeedEvents } from '~/services/events.server'
import {
  listMyArtifactsLimited,
  listRecentArtifactsLimited,
} from '~/services/home/home.server'
import { registerArtifactResource } from '~/services/mcp/artifact-resource.server'
import { searchPalette } from '~/services/search/search-palette.server'

const VIEWER_SAMPLE = [1, 2, 3, 8, 14, 15, 16, 21, 28, 30].flatMap((index) => [
  `v${index}.0`,
  `v${index}.1`,
])
const UNJOINED_PROJECTS = new Set([15, 16])
const MCP_CONTAINERS = new Set([0, 2, 15])

type Db = Kysely<DB>
type File = {
  id: string
  workspace_id: string
  owner_user_id: string
  visibility: string
  container_id: string
  kind: string
  archived: number
  joined: number
  list: number
  open: number
  revoked: number
  grant: number
  active_link: number
}

function seed(sqlite: ReturnType<typeof createMigratedInMemoryDb>['sqlite']) {
  seedAccessMatrix(sqlite, {
    artifactsInContainerWorkspace: true,
    viewerIds: VIEWER_SAMPLE,
  })
  seedSkillTwins(sqlite)
  const viewer = `substr(c.id, 1, instr(c.id, '/') - 1)`
  const containerNumber = `CAST(substr(c.id, instr(c.id, '/') + 1) AS INTEGER)`
  sqlite.exec(`
    UPDATE shareables SET name = id;
    INSERT INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_id, created_at)
      SELECT 'created:' || id, workspace_id, 'artifact_created', id, owner_user_id, 'created:' || id, '${NOW}'
      FROM shareables;
    INSERT OR IGNORE INTO project_members (container_id, user_id, joined_at, last_seen_at)
      SELECT c.id, ${viewer}, '${NOW}', '${NOW}'
      FROM artifact_containers c
      WHERE c.kind = 'project'
        AND ${containerNumber} NOT IN (${[...UNJOINED_PROJECTS].join(', ')});
    INSERT INTO shareable_viewer_recency (shareable_id, viewer_user_id, first_viewed_at, last_viewed_at, viewed_title)
      SELECT s.id, ${viewer}, '${NOW}', '${NOW}', s.id
      FROM shareables s JOIN artifact_containers c ON c.id = s.container_id;
    INSERT INTO versions (id, number, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
      SELECT 'ver:' || s.id, 1, s.id, 'html_page', 'published', '/index.html', 'r2:' || s.id, 10, 'sha', s.owner_user_id, '${NOW}', '${NOW}'
      FROM shareables s JOIN artifact_containers c ON c.id = s.container_id
      WHERE ${containerNumber} IN (${[...MCP_CONTAINERS].join(', ')})
        AND (s.link_expires_at IS NULL AND s.link_suspended_at IS NULL);
    UPDATE shareables SET current_version_id = 'ver:' || id
      WHERE EXISTS (SELECT 1 FROM versions v WHERE v.id = 'ver:' || shareables.id);
  `)
}

async function sessionUser(db: Db, id: string): Promise<SessionUser> {
  const row = await db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow()
  return {
    id,
    email: row.email,
    emailVerified: row.email_verified === 1,
    name: row.name,
    image: null,
    workspaceId: row.workspace_id,
    hd: null,
    msTenantId: null,
    locale: null,
    kind: row.kind === 'bot' ? 'bot' : 'human',
  }
}

async function viewerFiles(db: Db, user: SessionUser): Promise<File[]> {
  const rows = await db
    .selectFrom('shareables')
    .innerJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id',
      'shareables.workspace_id',
      'shareables.owner_user_id',
      'shareables.visibility',
      'shareables.container_id',
      'c.kind',
      sql<number>`c.archived_at IS NOT NULL`.as('archived'),
      sql<number>`EXISTS (SELECT 1 FROM project_members pm WHERE pm.container_id = c.id AND pm.user_id = ${user.id})`.as(
        'joined',
      ),
      sql<number>`CASE WHEN ${canListSql({ viewerUserId: user.id, now: NOW })} THEN 1 ELSE 0 END`.as(
        'list',
      ),
      sql<number>`CASE WHEN ${canOpenSql({ viewerUserId: user.id, now: NOW })} THEN 1 ELSE 0 END`.as(
        'open',
      ),
      sql<number>`CASE WHEN ${workspaceAccessRevokedSql(sql.ref('shareables.workspace_id'), user.id)} THEN 1 ELSE 0 END`.as(
        'revoked',
      ),
      sql<number>`${user.emailVerified ? 1 : 0} = 1 AND EXISTS (SELECT 1 FROM shareable_grants g WHERE g.shareable_id = shareables.id AND lower(g.granted_email) = lower(${user.email}))`.as(
        'grant',
      ),
      sql<number>`CASE WHEN ${anonymousLinkAllowedSql(NOW)} THEN 1 ELSE 0 END`.as(
        'active_link',
      ),
    ])
    .where('shareables.artifact_kind', '!=', 'skill')
    .where('shareables.id', '>', `${user.id}/`)
    .where('shareables.id', '<', `${user.id}0`)
    .execute()
  return rows as File[]
}

function containerIndex(file: File) {
  return Number(file.id.split('/')[1])
}

const owned = (user: SessionUser, file: File) =>
  file.owner_user_id === user.id && file.revoked === 0

const recentShown = (user: SessionUser, file: File) =>
  file.open === 1 &&
  (owned(user, file) ||
    file.grant === 1 ||
    ((file.archived === 0 ||
      file.visibility === 'private' ||
      file.visibility === 'link') &&
      (file.visibility !== 'link' || file.active_link === 1)))

async function mcpList(db: Db, user: SessionUser) {
  let template: ResourceTemplate | undefined
  const server = {
    registerResource: (_name: string, value: ResourceTemplate) => {
      template ??= value
      return {}
    },
  }
  registerArtifactResource(server as never, {
    identity: { userId: user.id, clientId: null, scopes: [], mode: 'dev' },
    skillsEnabled: false,
    skillsExtensionEnabled: false,
    db,
    executionContext: {} as ExecutionContext,
    baseUrl: 'https://app.example.test',
    rateLimiters: { perUser: null, perWorkspace: null },
  })
  const result = await template!.listCallback!({} as never)
  return result.resources.map((resource) => String(resource.title))
}

const agentAuthority = (user: SessionUser) =>
  ({
    kind: 'agent',
    familyId: 'family',
    workspaceId: user.workspaceId,
    projectId: 'project',
    projectNameSnapshot: 'Project',
    agentProfileId: 'profile',
  }) satisfies Extract<CliAuthority, { kind: 'agent' }>

test('every workspace and global list shows the files canListSql lists, never a skill, plus the narrowing each list keeps', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  const { db, sqlite } = createMigratedInMemoryDb()
  seed(sqlite)

  const mismatches = new Map<string, string[]>()
  const record = (list: string, got: Iterable<string>, want: Set<string>) => {
    const gotSet = new Set(got)
    const wrong = [
      ...[...gotSet].filter((id) => !want.has(id)).map((id) => `+ ${id}`),
      ...[...want].filter((id) => !gotSet.has(id)).map((id) => `- ${id}`),
    ]
    mismatches.set(list, [...(mismatches.get(list) ?? []), ...wrong])
  }
  const recordSubset = (
    list: string,
    got: string[],
    want: Set<string>,
    limit: number,
  ) => {
    const wrong = got.filter((id) => !want.has(id)).map((id) => `+ ${id}`)
    if (got.length !== Math.min(limit, want.size))
      wrong.push(`${got.length} rows, want ${Math.min(limit, want.size)}`)
    mismatches.set(list, [...(mismatches.get(list) ?? []), ...wrong])
  }
  const ids = (files: File[], keep: (file: File) => boolean) =>
    new Set(files.filter(keep).map((file) => file.id))

  for (const id of VIEWER_SAMPLE) {
    const user = await sessionUser(db, id)
    const files = await viewerFiles(db, user)
    const inWorkspace = (file: File) => file.workspace_id === user.workspaceId

    const feed = async (slice: 'all' | 'mine') => {
      try {
        return (
          await listFeedEvents(db, {
            user,
            slice,
            timeZone: 'UTC',
            targetRows: 100_000,
            maxRawEvents: 100_000,
          })
        ).rows
      } catch (error) {
        return error as Error
      }
    }
    const all = await feed('all')
    record(
      'feed all',
      all instanceof Error
        ? [`throws ${all.message}`]
        : all.map((r) => r.shareableId),
      ids(files, (file) => file.list === 1 && inWorkspace(file)),
    )
    const mine = await feed('mine')
    const additions = new Map<string, number>()
    if (!(mine instanceof Error))
      for (const row of mine)
        additions.set(
          row.containerId!,
          (additions.get(row.containerId!) ?? 0) + (row.addCount ?? 1),
        )
    const wantAdditions = new Map<string, number>()
    for (const file of files)
      if (
        file.list === 1 &&
        file.owner_user_id !== user.id &&
        file.joined === 1
      )
        wantAdditions.set(
          file.container_id,
          (wantAdditions.get(file.container_id) ?? 0) + 1,
        )
    record(
      'feed mine additions',
      mine instanceof Error
        ? [`throws ${mine.message}`]
        : [...additions].map(([container, count]) => `${container} ${count}`),
      new Set(
        [...wantAdditions].map(([container, count]) => `${container} ${count}`),
      ),
    )

    const recents = await listRecentArtifactsLimited(db, user, 100_000)
    record(
      'recents',
      recents.filter((row) => row.visible).map((row) => row.id),
      ids(files, (file) => recentShown(user, file)),
    )

    record(
      'home own files',
      (
        await listMyArtifactsLimited(db, user.id, user.workspaceId, 100_000)
      ).map((row) => row.id),
      ids(
        files,
        (file) =>
          file.list === 1 &&
          owned(user, file) &&
          inWorkspace(file) &&
          file.archived === 0,
      ),
    )

    const palette = await searchPalette(db, user, `${id}/`, NOW)
    recordSubset(
      'palette own files',
      palette.ownFiles.map((row) => row.id),
      ids(files, (file) => file.list === 1 && owned(user, file)),
      5,
    )
    recordSubset(
      'palette recents',
      palette.recent.map((row) => row.id),
      ids(files, (file) => recentShown(user, file)),
      5,
    )

    const resolved: string[] = []
    for (const file of files.filter((_, index) => index % 7 === 0)) {
      const result = await resolveCliCandidates(db, user, file.id)
      if (
        result.candidates.some((c) => c.kind === 'artifact' && c.id === file.id)
      )
        resolved.push(file.id)
    }
    record(
      'CLI resolve',
      resolved,
      ids(
        files.filter((_, index) => index % 7 === 0),
        (file) => file.list === 1 && inWorkspace(file),
      ),
    )

    const isAdmin =
      (await db
        .selectFrom('workspace_members')
        .innerJoin(
          'workspaces',
          'workspaces.id',
          'workspace_members.workspace_id',
        )
        .select('workspace_members.user_id')
        .where('workspace_members.workspace_id', '=', user.workspaceId)
        .where('workspace_members.user_id', '=', user.id)
        .where('workspace_members.status', '=', 'active')
        .where('workspace_members.role', 'in', ['owner', 'admin'])
        .where('workspaces.plan', '=', 'team')
        .executeTakeFirst()) !== undefined
    if (user.kind === 'human')
      record(
        'MCP resources',
        await mcpList(db, user),
        ids(
          files,
          (file) =>
            MCP_CONTAINERS.has(containerIndex(file)) &&
            ['open', 'sharingOff'].includes(file.id.split('/')[3]!) &&
            file.list === 1 &&
            (owned(user, file) ||
              file.grant === 1 ||
              (file.visibility !== 'link' &&
                (inWorkspace(file) || file.joined === 1)) ||
              (file.visibility === 'link' && isAdmin && inWorkspace(file))),
        ),
      )

    const authority = agentAuthority(user)
    const agentReads: string[] = []
    for (const file of files.filter((_, index) => index % 3 === 0)) {
      const read = await authorizeAgentArtifactRead(
        db,
        user,
        authority,
        file.id,
      )
      if (read.kind === 'authorized') agentReads.push(file.id)
    }
    const agentListed: string[] = []
    let cursor: string | undefined
    for (;;) {
      const result = await listAgentReadableArtifacts(db, user, authority, {
        baseUrl: 'https://app.example.test',
        cursor,
      })
      if (result.kind !== 'ok') break
      agentListed.push(...result.data.artifacts.map((artifact) => artifact.id))
      if (!result.data.next_cursor) break
      cursor = result.data.next_cursor
    }
    // The agent rule's workspace branch is a person's agent credential. A bot
    // holds an ordinary-bot one, which reads only its explicit-role projects.
    const agentReadable = (file: File) => {
      const container = CONTAINERS[containerIndex(file)]
      return (
        user.kind === 'human' &&
        inWorkspace(file) &&
        file.kind === 'project' &&
        file.archived === 0 &&
        file.revoked === 0 &&
        (file.visibility === 'workspace' ||
          (file.visibility === 'project' &&
            (container!.base === 'workspace' ||
              (user.emailVerified && container!.audience))))
      )
    }
    record(
      'agent reads',
      agentReads,
      ids(
        files.filter((_, index) => index % 3 === 0),
        (file) => file.open === 1 && agentReadable(file),
      ),
    )
    record(
      'agent list',
      agentListed,
      ids(files, (file) => file.list === 1 && agentReadable(file)),
    )
  }

  const counts = Object.fromEntries(
    [...mismatches].map(([list, wrong]) => [list, wrong.length]),
  )
  console.log('workspace list mismatches', counts)
  for (const [list, wrong] of mismatches)
    if (wrong.length)
      console.log(
        list,
        wrong.slice(0, 5).map((line) => {
          const id = line.slice(2)
          return id.split('/').length === 5
            ? `${line} ${describeCase(id)}`
            : line
        }),
      )
  expect(counts).toEqual(
    Object.fromEntries([...mismatches.keys()].map((list) => [list, 0])),
  )
  vi.useRealTimers()
  await db.destroy()
}, 600_000)
