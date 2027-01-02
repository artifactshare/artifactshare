import {
  type InventoryArtifactsFilters,
  type InventoryProjectEntry,
  INVENTORY_PAGE_SIZE,
  type InventoryArtifactEntry,
} from '~/lib/team-management'
import { versionLogicalBytesSql } from '~/services/physical-storage.server'
import { isVisibility } from '~/lib/shareable-types'
import { parsePageParam } from '~/lib/pagination'
import { type Kysely, sql } from 'kysely'
import type { DB } from '~/types/db'
import { displayTitleSql } from '~/lib/display-title-sql.server'

export function parseInventoryArtifactsFilters(
  searchParams: URLSearchParams,
): InventoryArtifactsFilters {
  const visibility = searchParams.get('visibility')
  const sort = searchParams.get('sort')
  return {
    visibility: isVisibility(visibility) ? visibility : 'all',
    sort: sort === 'size' ? 'size' : 'updated',
    page: parsePageParam(searchParams),
  }
}

export async function loadWorkspaceInventoryProjectsPage(
  db: Kysely<DB>,
  workspaceId: string,
  requestedPage: number,
): Promise<{ projects: InventoryProjectEntry[]; total: number; page: number }> {
  const base = db
    .selectFrom('artifact_containers as c')
    .where('c.workspace_id', '=', workspaceId)
    .where('c.kind', '=', 'project')
  const countRow = await base
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .executeTakeFirstOrThrow()
  const total = Number(countRow.count)
  if (!total) return { projects: [], total: 0, page: 1 }
  const pageCount = Math.max(1, Math.ceil(total / INVENTORY_PAGE_SIZE))
  const page = Math.min(
    Number.isFinite(requestedPage) && requestedPage >= 1 ? requestedPage : 1,
    pageCount,
  )
  // invariant: unary + keeps SQLite on the container index (test: apps/web/app/d1-tests/workspace-inventory-rows-read.test.ts)
  const measured = base
    .leftJoin('shareables as s', (join) =>
      join
        .onRef('s.container_id', '=', 'c.id')
        .on(sql<boolean>`+s.workspace_id = c.workspace_id`),
    )
    .select(({ fn }) => [
      'c.id',
      'c.name',
      'c.archived_at',
      'c.base_visibility',
      'c.updated_at',
      fn.count<number>('s.id').as('artifact_count'),
      sql<
        number | null
      >`SUM((SELECT SUM(${versionLogicalBytesSql('v')}) FROM versions v WHERE v.shareable_id = s.id AND v.status = 'published'))`.as(
        'size_bytes',
      ),
    ])
    .groupBy('c.id')
  const rows = await db
    .selectFrom(measured.as('c'))
    .selectAll()
    .orderBy(sql`COALESCE(c.size_bytes, 0)`, 'desc')
    .orderBy('c.id', 'asc')
    .limit(INVENTORY_PAGE_SIZE)
    .offset((page - 1) * INVENTORY_PAGE_SIZE)
    .execute()
  return {
    total,
    page,
    projects: rows.map((row) => ({
      id: row.id,
      name: row.name,
      archivedAt: row.archived_at,
      baseVisibility: row.base_visibility,
      artifactCount: Number(row.artifact_count),
      sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
      updatedAt: row.updated_at,
    })),
  }
}

export async function loadWorkspaceInventoryArtifactsPage(
  db: Kysely<DB>,
  workspaceId: string,
  filters: InventoryArtifactsFilters,
): Promise<{
  artifacts: InventoryArtifactEntry[]
  total: number
  page: number
}> {
  const base = db
    .selectFrom('shareables as s')
    .innerJoin('users as u', 'u.id', 's.owner_user_id')
    .innerJoin('artifact_containers as c', (join) =>
      join
        .onRef('c.id', '=', 's.container_id')
        .on('c.workspace_id', '=', workspaceId),
    )
    .where('s.workspace_id', '=', workspaceId)
    .where('s.artifact_kind', '!=', 'skill')
  const filtered =
    filters.visibility === 'all'
      ? base
      : base.where('s.visibility', '=', filters.visibility)
  const countRow = await filtered
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .executeTakeFirstOrThrow()
  const total = Number(countRow.count)
  if (!total) return { artifacts: [], total: 0, page: 1 }
  const pageCount = Math.max(1, Math.ceil(total / INVENTORY_PAGE_SIZE))
  const page = Math.min(filters.page, pageCount)
  const rows = await filtered
    .select([
      's.id',
      displayTitleSql('s').as('name'),
      'u.name as owner_name',
      'u.email as owner_email',
      'c.kind as location_kind',
      'c.name as location_name',
      's.visibility',
      's.activity_at as updated_at',
      sql<
        number | null
      >`(SELECT SUM(${versionLogicalBytesSql('v')}) FROM versions v WHERE v.shareable_id = s.id AND v.status = 'published')`.as(
        'size_bytes',
      ),
    ])
    .orderBy(
      filters.sort === 'size' ? sql`COALESCE(size_bytes, 0)` : 's.activity_at',
      'desc',
    )
    .orderBy('s.id', 'asc')
    .limit(INVENTORY_PAGE_SIZE)
    .offset((page - 1) * INVENTORY_PAGE_SIZE)
    .execute()
  return {
    total,
    page,
    artifacts: rows.map((row) => ({
      id: row.id,
      name: row.name,
      owner: { name: row.owner_name, email: row.owner_email },
      location: { kind: row.location_kind, name: row.location_name },
      visibility: row.visibility,
      sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
      updatedAt: row.updated_at,
    })),
  }
}
