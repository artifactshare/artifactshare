import { expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sql, type Kysely } from 'kysely'
import {
  canListSql,
  canOpenSql,
  workspaceAccessRevokedSql,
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
import {
  discoverCandidates,
  enumerateSuggestionIds,
  resolveSearchSelections,
} from './search-discovery.server'
import type { DiscoveryFilters } from '~/lib/search-input'
import {
  LOCAL_VISIBILITY_SCHEMA,
  visibilityPredicate,
} from '../search-index/visibility'
import { searchVisibilitySources } from './search-visibility.server'
import { searchSuggestions } from './search.server'
import type { SearchIndex } from '../search-index/query'

const VIEWER_SAMPLE = [1, 2, 3, 5, 8, 14, 15, 16, 21, 28, 30].flatMap(
  (index) => [`v${index}.0`, `v${index}.1`],
)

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
  viewed: number
  list: number
  open: number
  grant: number
  audience: number
  revoked: number
}

function seed(sqlite: DatabaseSync) {
  seedAccessMatrix(sqlite, {
    artifactsInContainerWorkspace: true,
    viewerIds: VIEWER_SAMPLE,
  })
  seedSkillTwins(sqlite)
  const viewer = `substr(c.id, 1, instr(c.id, '/') - 1)`
  const containerNumber = `CAST(substr(c.id, instr(c.id, '/') + 1) AS INTEGER)`
  sqlite.exec(`
    UPDATE shareables SET name = id;
    INSERT INTO shareable_viewer_recency (shareable_id, viewer_user_id, first_viewed_at, last_viewed_at, viewed_title)
      SELECT s.id, ${viewer}, '${NOW}', '${NOW}', s.id
      FROM shareables s JOIN artifact_containers c ON c.id = s.container_id
      WHERE ${containerNumber} % 2 = 0;
  `)
}

async function viewerFiles(db: Db, id: string): Promise<File[]> {
  const user = await db
    .selectFrom('users')
    .select(['email', 'email_verified'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow()
  const verified = user.email_verified === 1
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
      sql<number>`EXISTS (SELECT 1 FROM project_members pm WHERE pm.container_id = c.id AND pm.user_id = ${id})`.as(
        'joined',
      ),
      sql<number>`EXISTS (SELECT 1 FROM shareable_viewer_recency r WHERE r.shareable_id = shareables.id AND r.viewer_user_id = ${id})`.as(
        'viewed',
      ),
      sql<number>`CASE WHEN ${canListSql({ viewerUserId: id, now: NOW })} THEN 1 ELSE 0 END`.as(
        'list',
      ),
      sql<number>`CASE WHEN ${canOpenSql({ viewerUserId: id, now: NOW })} THEN 1 ELSE 0 END`.as(
        'open',
      ),
      sql<number>`${verified ? 1 : 0} = 1 AND EXISTS (SELECT 1 FROM shareable_grants g WHERE g.shareable_id = shareables.id AND lower(g.granted_email) = lower(${user.email}))`.as(
        'grant',
      ),
      sql<number>`CASE WHEN ${workspaceAccessRevokedSql(sql.ref('shareables.workspace_id'), id)} THEN 1 ELSE 0 END`.as(
        'revoked',
      ),
      sql<number>`${verified ? 1 : 0} = 1 AND shareables.visibility = 'project' AND EXISTS (SELECT 1 FROM project_share_defaults d WHERE d.project_container_id = c.id AND lower(d.email) = lower(${user.email}))`.as(
        'audience',
      ),
    ])
    .where('shareables.artifact_kind', '!=', 'skill')
    .where('shareables.id', '>', `${id}/`)
    .where('shareables.id', '<', `${id}0`)
    .execute()
  return rows as File[]
}

function localIndexes(sqlite: DatabaseSync) {
  const cache = new Map<string, DatabaseSync>()
  return (workspaceId: string) => {
    const cached = cache.get(workspaceId)
    if (cached) return cached
    const local = new DatabaseSync(':memory:')
    local.exec(
      `${LOCAL_VISIBILITY_SCHEMA} CREATE TABLE documents (shareable TEXT PRIMARY KEY);`,
    )
    const files = sqlite
      .prepare(
        'SELECT id, owner_user_id, container_id, visibility, link_expires_at, link_suspended_at FROM shareables WHERE workspace_id = ?',
      )
      .all(workspaceId) as Array<Record<string, string | null>>
    for (const file of files) {
      local
        .prepare('INSERT INTO documents (shareable) VALUES (?)')
        .run(file.id!)
      local
        .prepare('INSERT INTO file_policy VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          file.id!,
          file.owner_user_id!,
          file.container_id!,
          file.visibility!,
          file.link_expires_at!,
          file.link_suspended_at!,
        )
    }
    const containers = sqlite
      .prepare(
        'SELECT id, kind, base_visibility, created_by_id, archived_at FROM artifact_containers WHERE workspace_id = ?',
      )
      .all(workspaceId) as Array<Record<string, string | null>>
    for (const c of containers)
      local
        .prepare('INSERT INTO container_policy VALUES (?, ?, ?, ?, ?)')
        .run(
          c.id!,
          c.kind!,
          c.base_visibility!,
          c.created_by_id!,
          c.archived_at!,
        )
    const workspace = sqlite
      .prepare('SELECT link_sharing_enabled FROM workspaces WHERE id = ?')
      .get(workspaceId) as { link_sharing_enabled: number }
    local
      .prepare('INSERT INTO workspace_policy VALUES (1, ?)')
      .run(workspace.link_sharing_enabled)
    cache.set(workspaceId, local)
    return local
  }
}

async function indexSearch(
  db: Db,
  local: ReturnType<typeof localIndexes>,
  viewerUserId: string,
  filters: DiscoveryFilters,
) {
  const found: string[] = []
  for (const source of await searchVisibilitySources(
    db,
    viewerUserId,
    filters,
    NOW,
  )) {
    const predicate = visibilityPredicate(source.visibility)
    const candidates = (
      local(source.workspaceId)
        .prepare(
          `SELECT d.shareable AS id FROM documents d WHERE ${predicate.sql}`,
        )
        .all(...predicate.bindings) as Array<{ id: string }>
    ).map((row) => row.id)
    for (let offset = 0; offset < candidates.length; offset += 2000)
      for (const row of await discoverCandidates(db, {
        ...filters,
        viewerUserId,
        workspaceId: source.workspaceId,
        candidateIds: candidates.slice(offset, offset + 2000),
        now: NOW,
      }))
        found.push(row.id)
  }
  return found
}

function suggestionIndex(): SearchIndex {
  return {
    search: async (request) => ({
      items: (request.allowedIds ?? []).map((id, rank) => ({
        id,
        tier: 'all',
        rank,
        activityAt: NOW,
      })),
      visibilityProtocol: 2,
      nextCursor: null,
    }),
    groupMembers: async () => ({
      items: [],
      visibilityProtocol: 2,
      nextCursor: null,
    }),
    details: async (_input, ids) =>
      ids.map((id) => ({ id, path: 'index.html', excerpt: '' })),
  }
}

const agentAuthority = (workspaceId: string) =>
  ({
    kind: 'agent',
    familyId: 'family',
    workspaceId,
    projectId: 'project',
    projectNameSnapshot: 'Project',
    agentProfileId: 'profile',
  }) satisfies Extract<CliAuthority, { kind: 'agent' }>

test('every search path returns the files canListSql lists or the viewer viewed and can open, never a skill, plus the narrowing each path keeps', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  seed(sqlite)
  const local = localIndexes(sqlite)
  const dump: Record<string, string[]> = {}
  const mismatches = new Map<string, string[]>()
  const record = (
    path: string,
    viewer: string,
    got: Iterable<string>,
    want: Set<string>,
  ) => {
    const gotSet = new Set(got)
    dump[`${path} ${viewer}`] = [...gotSet].sort()
    const wrong = [
      ...[...gotSet].filter((id) => !want.has(id)).map((id) => `+ ${id}`),
      ...[...want].filter((id) => !gotSet.has(id)).map((id) => `- ${id}`),
    ]
    mismatches.set(path, [...(mismatches.get(path) ?? []), ...wrong])
  }
  const ids = (files: File[], keep: (file: File) => boolean) =>
    new Set(files.filter(keep).map((file) => file.id))

  for (const id of VIEWER_SAMPLE) {
    const user = await db
      .selectFrom('users')
      .select(['workspace_id', 'kind'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    const files = await viewerFiles(db, id)
    const discoverable = (file: File) =>
      file.list === 1 || (file.viewed === 1 && file.open === 1)
    const unarchived = (file: File) =>
      file.kind !== 'project' || file.archived === 0
    const suggestable = (file: File) =>
      file.owner_user_id === id ||
      file.grant === 1 ||
      file.joined === 1 ||
      file.audience === 1 ||
      file.viewed === 1

    record(
      'human search',
      id,
      await indexSearch(db, local, id, {}),
      ids(files, (file) => discoverable(file) && unarchived(file)),
    )
    record(
      'human search, archived included',
      id,
      await indexSearch(db, local, id, { includeArchived: true }),
      ids(files, discoverable),
    )

    // The agent rule's workspace branch is a person's agent credential. A bot
    // holds an ordinary-bot one, which reads only its explicit-role projects.
    const agentReadable = (file: File) => {
      const container = CONTAINERS[Number(file.id.split('/')[1])]
      return (
        user.kind === 'human' &&
        file.workspace_id === user.workspace_id &&
        file.kind === 'project' &&
        file.archived === 0 &&
        file.revoked === 0 &&
        (file.visibility === 'workspace' ||
          (file.visibility === 'project' &&
            (container!.base === 'workspace' || file.audience === 1)))
      )
    }
    record(
      'agent search',
      id,
      await indexSearch(db, local, id, {
        credentialScope: agentAuthority(user.workspace_id),
      }),
      ids(files, (file) => discoverable(file) && agentReadable(file)),
    )

    const suggestions = await enumerateSuggestionIds(db, {
      viewerUserId: id,
      now: NOW,
    })
    record(
      'palette suggestion domain',
      id,
      suggestions.flatMap((group) => group.ids),
      ids(
        files,
        (file) => discoverable(file) && unarchived(file) && suggestable(file),
      ),
    )
    const shown = await searchSuggestions(
      db,
      suggestionIndex,
      { id },
      { query: id, filters: {}, sort: 'relevance', pageSize: 6 },
      NOW,
    )
    const shownWrong = shown.files
      .map((file) => file.id)
      .filter(
        (shownId) =>
          !dump[`palette suggestion domain ${id}`]!.includes(shownId),
      )
    mismatches.set('palette suggestions shown', [
      ...(mismatches.get('palette suggestions shown') ?? []),
      ...shownWrong.map((shownId) => `+ ${shownId}`),
    ])

    const recent = await searchSuggestions(
      db,
      suggestionIndex,
      { id },
      { query: '', filters: {}, sort: 'relevance', pageSize: 6 },
      NOW,
    )
    const recentWant = ids(
      files,
      (file) => file.viewed === 1 && discoverable(file) && unarchived(file),
    )
    const recentGot = recent.recent.map((file) => file.id)
    dump[`palette recents ${id}`] = recentGot
    mismatches.set('palette recents', [
      ...(mismatches.get('palette recents') ?? []),
      ...recentGot
        .filter((got) => !recentWant.has(got))
        .map((got) => `+ ${got}`),
      ...(recentGot.length === Math.min(6, recentWant.size)
        ? []
        : [`${recentGot.length} rows, want ${Math.min(6, recentWant.size)}`]),
    ])

    const owners = [...new Set(files.map((file) => file.owner_user_id))]
    const projects = [...new Set(files.map((file) => file.container_id))]
    const selections = await resolveSearchSelections(db, id, owners, projects)
    record(
      'selection labels',
      id,
      [
        ...selections.owners.map((owner) => `owner ${owner.id}`),
        ...selections.projects.map((project) => `project ${project.id}`),
      ],
      new Set([
        ...files
          .filter(discoverable)
          .map((file) => `owner ${file.owner_user_id}`),
        ...files
          .filter((file) => discoverable(file) && file.kind === 'project')
          .map((file) => `project ${file.container_id}`),
      ]),
    )
  }

  if (process.env.SEARCH_LISTS_DUMP)
    writeFileSync(
      process.env.SEARCH_LISTS_DUMP,
      JSON.stringify({ dump, mismatches: Object.fromEntries(mismatches) }),
    )
  const counts = Object.fromEntries(
    [...mismatches].map(([path, wrong]) => [path, wrong.length]),
  )
  console.log('search path mismatches', counts)
  for (const [path, wrong] of mismatches)
    if (wrong.length)
      console.log(
        path,
        wrong.slice(0, 5).map((line) => {
          const fileId = line.slice(2)
          return fileId.split('/').length === 5
            ? `${line} ${describeCase(fileId)}`
            : line
        }),
      )
  expect(counts).toEqual(
    Object.fromEntries([...mismatches.keys()].map((path) => [path, 0])),
  )
  await db.destroy()
}, 600_000)
