import {
  sql,
  type Kysely,
  type SelectQueryBuilder,
  type CompiledQuery,
  type Nullable,
  type Selectable,
} from 'kysely'
import { lowerEmail } from '~/lib/grant-emails.server'
import { visibleShareables } from '~/modules/access'
import type { DB } from '~/types/db'
import type { CliAuthority } from './cli-authority.server'
import { agentReadableShareableSql } from './agent-scope.server'
import { grantMatchEmail } from './access.server'

export type DiscoveryFilters = {
  credentialScope?: Extract<CliAuthority, { kind: 'agent' }>
  ownerUserIds?: readonly string[]
  location?: { kind: 'home' } | { kind: 'project'; id: string }
  ownerUserId?: string
  containerId?: string
  includeArchived?: boolean
  date?: { field: 'updated' | 'viewed'; from?: Date; to?: Date }
}
export type DiscoveryInput = DiscoveryFilters & {
  viewerUserId: string
  viewer?: DiscoveryViewer
  now?: string
}
export type CandidateDiscoveryInput = DiscoveryInput & {
  workspaceId: string
  candidateIds: readonly string[]
}
export type DiscoveredId = { id: string; workspaceId: string }
type DiscoveryQuery = SelectQueryBuilder<
  DB & {
    s: Selectable<DB['shareables']>
    c: Nullable<DB['artifact_containers']>
  },
  's' | 'c',
  DiscoveredId
>

function viewerQuery(db: Kysely<DB>, viewerUserId: string) {
  return db
    .selectFrom('users as u')
    .leftJoin('workspace_members as m', (join) =>
      join
        .onRef('m.workspace_id', '=', 'u.workspace_id')
        .onRef('m.user_id', '=', 'u.id'),
    )
    .select([
      'u.id',
      'u.workspace_id',
      'u.email',
      'u.email_verified',
      'm.status as member_status',
    ])
    .where('u.id', '=', viewerUserId)
}
declare const liveViewer: unique symbol
export type DiscoveryViewer = {
  id: string
  workspace_id: string
  email: string
  email_verified: number
  member_status: 'active' | 'removed' | null
} & { readonly [liveViewer]: true }
export async function loadDiscoveryViewer(
  db: Kysely<DB>,
  viewerUserId: string,
): Promise<DiscoveryViewer | undefined> {
  const row: Omit<DiscoveryViewer, typeof liveViewer> | undefined =
    await viewerQuery(db, viewerUserId).executeTakeFirst()
  return row as DiscoveryViewer | undefined
}
function inputViewer(
  db: Kysely<DB>,
  input: Pick<DiscoveryInput, 'viewerUserId' | 'viewer'>,
) {
  return input.viewer?.id === input.viewerUserId
    ? input.viewer
    : loadDiscoveryViewer(db, input.viewerUserId)
}

function discoveryQuery(
  db: Kysely<DB>,
  viewerUserId: string,
  filters: DiscoveryFilters,
  now: string,
): DiscoveryQuery {
  let query = db
    .selectFrom(
      visibleShareables(db, { kind: 'discoverable', viewerUserId }, now)
        .selectAll()
        .as('s'),
    )
    .leftJoin('artifact_containers as c', 'c.id', 's.container_id')
    .select(['s.id', 's.workspace_id as workspaceId'])
  if (filters.credentialScope)
    query = query.where(sql<boolean>`EXISTS (
      SELECT 1 FROM users AS search_viewer
      WHERE search_viewer.id = ${viewerUserId}
        AND ${agentReadableShareableSql('search_viewer', filters.credentialScope, 's')}
    )`)
  if (!filters.includeArchived)
    query = query.where(
      sql<boolean>`(c.kind IS NOT 'project' OR c.archived_at IS NULL)`,
    )
  if (filters.ownerUserIds !== undefined)
    query = query.where(
      sql<boolean>`+s.owner_user_id IN (SELECT value FROM json_each(${JSON.stringify(filters.ownerUserIds)}))`,
    )
  if (filters.location?.kind === 'home')
    query = query.where('c.kind', '=', 'inbox')
  if (filters.location?.kind === 'project')
    query = query.where(sql<boolean>`+s.container_id = ${filters.location.id}`)
  if (filters.ownerUserId !== undefined)
    query = query.where(sql<boolean>`+s.owner_user_id = ${filters.ownerUserId}`)
  if (filters.containerId !== undefined)
    query = query.where(sql<boolean>`+s.container_id = ${filters.containerId}`)
  if (filters.date?.from !== undefined || filters.date?.to !== undefined) {
    const date = filters.date
    const value =
      date.field === 'updated'
        ? sql.ref('s.activity_at')
        : sql<string>`(
      SELECT r.last_viewed_at FROM shareable_viewer_recency r
      WHERE r.shareable_id = s.id AND r.viewer_user_id = ${viewerUserId}
    )`
    const canonicalValue = sql<string>`strftime('%Y-%m-%dT%H:%M:%fZ', ${value})`
    if (date.from !== undefined)
      query = query.where(
        sql<boolean>`${canonicalValue} >= ${date.from.toISOString()}`,
      )
    if (date.to !== undefined)
      query = query.where(
        sql<boolean>`${canonicalValue} < ${date.to.toISOString()}`,
      )
  }
  return query
}

export function buildCandidateDiscoveryQuery(
  db: Kysely<DB>,
  viewerUserId: string,
  input: CandidateDiscoveryInput,
  now: string,
): DiscoveryQuery {
  return (
    discoveryQuery(db, viewerUserId, input, now)
      .where(
        sql<boolean>`s.id IN (SELECT value FROM json_each(${JSON.stringify(input.candidateIds)}))`,
      )
      // Disqualify workspace-leading indexes, including when filters are present.
      .where(sql<boolean>`+s.workspace_id = ${input.workspaceId}`)
  )
}

export function discoverCandidates(
  db: Kysely<DB>,
  input: CandidateDiscoveryInput,
): Promise<DiscoveredId[]> {
  if (!input.candidateIds.length) return Promise.resolve([])
  return buildCandidateDiscoveryQuery(
    db,
    input.viewerUserId,
    input,
    input.now ?? new Date().toISOString(),
  ).execute()
}

export const SUGGESTION_SOURCE_LIMIT = 2000
type SuggestionSourceQuery = {
  execute(): Promise<DiscoveredId[]>
  compile(): CompiledQuery<DiscoveredId>
  clearLimit(): SuggestionSourceQuery
}
export function buildSuggestionSourceQueries(
  db: Kysely<DB>,
  viewer: DiscoveryViewer,
  filters: DiscoveryFilters = {},
  now = new Date().toISOString(),
): SuggestionSourceQuery[] {
  const email = grantMatchEmail({
    email: viewer.email,
    emailVerified: viewer.email_verified === 1,
  })
  const base = discoveryQuery(db, viewer.id, filters, now)
  return [
    base
      .where('s.owner_user_id', '=', viewer.id)
      .orderBy('s.activity_at', 'desc')
      .orderBy('s.id', 'desc')
      .limit(SUGGESTION_SOURCE_LIMIT),
    base
      .innerJoin('shareable_viewer_recency as r', 'r.shareable_id', 's.id')
      .where('r.viewer_user_id', '=', viewer.id)
      .orderBy('r.last_viewed_at', 'desc')
      .limit(SUGGESTION_SOURCE_LIMIT),
    base
      .innerJoin('shareable_grants as g', 'g.shareable_id', 's.id')
      .where(sql<boolean>`${lowerEmail('g.granted_email')} = ${email}`)
      .orderBy('g.granted_at', 'desc')
      .limit(SUGGESTION_SOURCE_LIMIT),
    base
      .where(sql<boolean>`s.id IN (
        SELECT ids.value FROM project_members m, json_each((
          SELECT json_group_array(id) FROM (${base
            .where(sql<boolean>`s.container_id=m.container_id`)
            .orderBy('s.activity_at', 'desc')
            .orderBy('s.id', 'desc')
            .limit(SUGGESTION_SOURCE_LIMIT)})
        )) ids WHERE m.user_id=${viewer.id}
      )`)
      .orderBy('s.activity_at', 'desc')
      .orderBy('s.id', 'desc')
      .limit(SUGGESTION_SOURCE_LIMIT),
    base
      .where(sql<boolean>`s.id IN (
        SELECT ids.value FROM project_share_defaults d, json_each((
          SELECT json_group_array(id) FROM (${base
            .where(sql<boolean>`s.container_id=d.project_container_id`)
            .where('s.visibility', '=', 'project')
            .orderBy('s.activity_at', 'desc')
            .orderBy('s.id', 'desc')
            .limit(SUGGESTION_SOURCE_LIMIT)})
        )) ids WHERE ${lowerEmail('d.email')}=${email}
      )`)
      .orderBy('s.activity_at', 'desc')
      .orderBy('s.id', 'desc')
      .limit(SUGGESTION_SOURCE_LIMIT),
  ]
}

export async function enumerateSuggestionIds(
  db: Kysely<DB>,
  input: DiscoveryInput,
) {
  const viewer = await inputViewer(db, input)
  if (!viewer) return []
  const sources = await Promise.all(
    buildSuggestionSourceQueries(db, viewer, input, input.now).map((query) =>
      query.execute(),
    ),
  )
  const groups = new Map<string, Set<string>>()
  for (const row of sources.flat()) {
    const group = groups.get(row.workspaceId) ?? new Set<string>()
    group.add(row.id)
    groups.set(row.workspaceId, group)
  }
  const domain: Array<{ workspaceId: string; ids: string[] }> = []
  for (const [workspaceId, group] of groups) {
    const candidates = [...group]
    const accepted: string[] = []
    for (
      let offset = 0;
      offset < candidates.length;
      offset += SUGGESTION_SOURCE_LIMIT
    ) {
      const rows = await discoverSuggestionCandidates(db, {
        ...input,
        workspaceId,
        candidateIds: candidates.slice(
          offset,
          offset + SUGGESTION_SOURCE_LIMIT,
        ),
      })
      accepted.push(...rows.map((row) => row.id))
    }
    if (accepted.length) domain.push({ workspaceId, ids: accepted })
  }
  return domain
}

export async function discoverSuggestionCandidates(
  db: Kysely<DB>,
  input: CandidateDiscoveryInput,
): Promise<DiscoveredId[]> {
  const viewer = await inputViewer(db, input)
  if (!viewer || !input.candidateIds.length) return []
  return buildCandidateDiscoveryQuery(
    db,
    viewer.id,
    input,
    input.now ?? new Date().toISOString(),
  )
    .where(suggestionEligibility(viewer))
    .execute()
}

function suggestionEligibility(viewer: DiscoveryViewer) {
  const email = grantMatchEmail({
    email: viewer.email,
    emailVerified: viewer.email_verified === 1,
  })
  return sql<boolean>`(s.owner_user_id=${viewer.id}
      OR EXISTS (SELECT 1 FROM shareable_grants g WHERE g.shareable_id=s.id AND ${lowerEmail('g.granted_email')}=${email})
      OR EXISTS (SELECT 1 FROM project_members m WHERE m.container_id=s.container_id AND m.user_id=${viewer.id})
      OR (s.visibility='project' AND EXISTS (SELECT 1 FROM project_share_defaults d WHERE d.project_container_id=s.container_id AND ${lowerEmail('d.email')}=${email}))
      OR EXISTS (SELECT 1 FROM shareable_viewer_recency r WHERE r.shareable_id=s.id AND r.viewer_user_id=${viewer.id}))`
}

export async function suggestionOwners(
  db: Kysely<DB>,
  input: DiscoveryInput,
  query: string,
): Promise<Array<{ id: string; name: string }>> {
  const viewer = await inputViewer(db, input)
  if (!viewer) return []
  return buildSuggestionOwnersQuery(db, viewer, input, query).execute()
}

export function buildSuggestionOwnersQuery(
  db: Kysely<DB>,
  viewer: DiscoveryViewer,
  input: DiscoveryInput,
  query: string,
): SelectQueryBuilder<
  DB & { owner: DB['users'] },
  'owner',
  { id: string; name: string }
> {
  const eligible = discoveryQuery(
    db,
    viewer.id,
    input,
    input.now ?? new Date().toISOString(),
  )
    .where(sql<boolean>`s.owner_user_id=owner.id`)
    .where(suggestionEligibility(viewer))
  return db
    .selectFrom('users as owner')
    .select(['owner.id', sql<string>`coalesce(owner.name,'')`.as('name')])
    .where(
      sql<boolean>`instr(lower(coalesce(owner.name,'')),lower(${query}))>0`,
    )
    .where(sql<boolean>`EXISTS ${eligible}`)
    .orderBy('owner.id')
    .limit(3)
}

export async function resolveSearchSelections(
  db: Kysely<DB>,
  actor: string,
  ownerIds: string[],
  projectIds: string[],
  credentialScope?: DiscoveryFilters['credentialScope'],
  knownViewer?: DiscoveryViewer,
) {
  const viewer = await inputViewer(db, {
    viewerUserId: actor,
    viewer: knownViewer,
  })
  if (!viewer) return { owners: [], projects: [] }
  const eligible = discoveryQuery(
    db,
    viewer.id,
    { includeArchived: true, credentialScope },
    new Date().toISOString(),
  )
  const [owners, projects] = await Promise.all([
    ownerIds.length
      ? db
          .selectFrom('users as selected_owner')
          .select([
            'selected_owner.id',
            sql<string>`coalesce(selected_owner.name,'')`.as('name'),
          ])
          .where(
            sql<boolean>`selected_owner.id IN (SELECT value FROM json_each(${JSON.stringify(ownerIds)}))`,
          )
          .where(
            sql<boolean>`EXISTS ${eligible.where(sql<boolean>`s.owner_user_id=selected_owner.id`)}`,
          )
          .execute()
      : [],
    projectIds.length
      ? db
          .selectFrom('artifact_containers as selected_project')
          .select(['selected_project.id', 'selected_project.name'])
          .where('selected_project.kind', '=', 'project')
          .where(
            sql<boolean>`selected_project.id IN (SELECT value FROM json_each(${JSON.stringify(projectIds)}))`,
          )
          .where(
            sql<boolean>`EXISTS ${eligible.where(sql<boolean>`s.container_id=selected_project.id`)}`,
          )
          .execute()
      : [],
  ])
  return {
    owners,
    projects: projects.map((row) => ({ ...row, name: row.name ?? '' })),
  }
}
