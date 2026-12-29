import { sql } from 'kysely'
import { z } from 'zod'
import { withDb } from '~/services/db.server'
import { env } from 'cloudflare:workers'
import type { SessionUser } from '~/lib/user'
import { nowIso } from '~/lib/datetime'
import { decodeJsonCursor, encodeJsonCursor } from '~/lib/json-cursor'
import { PROJECT_CANDIDATE_SEARCH_THRESHOLD } from '~/lib/project-candidates'
import { loadAgentApprovalContext } from '~/services/cli/cli-device-authority.server'
import { projectPlacementSql } from '~/modules/access'
import {
  projectShareEffects,
  type ShareEffects,
} from './publisher-destinations.server'

export const PROJECT_CANDIDATE_PAGE_SIZE = 20
export { PROJECT_CANDIDATE_SEARCH_THRESHOLD }
const PROJECT_CANDIDATE_PURPOSES = [
  'bot-destination',
  'agent-approval',
  'app-destination',
] as const
export type ProjectCandidatePurpose =
  (typeof PROJECT_CANDIDATE_PURPOSES)[number]
export type ProjectCandidate = {
  id: string
  name: string
  baseVisibility: 'workspace' | 'private'
  updatedAt: string
  effects?: ShareEffects
}

export type ProjectCandidatesResponse = Awaited<
  ReturnType<typeof listProjectCandidates>
>

const CursorSchema = z.strictObject({
  purpose: z.enum(PROJECT_CANDIDATE_PURPOSES),
  query: z.string(),
  name: z.string(),
  id: z.string().min(1),
  preferredProjectId: z.string().min(1).nullable().default(null),
})
type Cursor = z.infer<typeof CursorSchema>

export function normalizeProjectCandidateQuery(value: string | null): string {
  return Array.from((value ?? '').trim().replace(/\s+/g, ' '))
    .slice(0, 100)
    .join('')
}

function encodeCursor(cursor: Cursor): string {
  return encodeJsonCursor(cursor)
}

export function decodeProjectCandidateCursor(
  value: string | null,
  purpose: ProjectCandidatePurpose,
  query: string,
): Cursor | null | 'invalid' {
  if (!value) return null
  const parsed = decodeJsonCursor(value, CursorSchema)
  if (!parsed || parsed.purpose !== purpose || parsed.query !== query)
    return 'invalid'
  return parsed
}

export async function isWorkspaceAdmin(user: SessionUser): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT role FROM workspace_members
      WHERE workspace_id = ? AND user_id = ? AND status = 'active'`,
  )
    .bind(user.workspaceId, user.id)
    .first<{ role: string }>()
  return row?.role === 'owner' || row?.role === 'admin'
}

export async function isOwnedPendingAgentCode(
  user: SessionUser,
  userCode: string,
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS found FROM deviceCode
      WHERE userCode = ? AND userId = ? AND preset = 'agent'
        AND status = 'pending' AND expiresAt > ?`,
  )
    .bind(userCode, user.id, nowIso())
    .first<{ found: number }>()
  return row?.found === 1
}

export async function listProjectCandidates(input: {
  user: SessionUser
  purpose: ProjectCandidatePurpose
  query: string
  cursor: Cursor | null
  userCode?: string
}): Promise<{
  projects: ProjectCandidate[]
  preferredProject: ProjectCandidate | null
  nextCursor: string | null
}> {
  const { user, purpose, query, cursor } = input
  if (purpose === 'agent-approval' && input.userCode) {
    const approval = await loadAgentApprovalContext(
      input.userCode,
      user.id,
      user.workspaceId,
      user.email,
    )
    if (approval?.projectSelector) {
      return {
        projects: approval.fixedProject ? [approval.fixedProject] : [],
        preferredProject: approval.fixedProject,
        nextCursor: null,
      }
    }
  }
  if (PROJECT_CANDIDATE_PAGE_SIZE <= PROJECT_CANDIDATE_SEARCH_THRESHOLD) {
    throw new Error('Project candidate page size must exceed search threshold')
  }
  const historicalPreferredProjectId = cursor
    ? cursor.preferredProjectId
    : await findPreferredProjectId(user, purpose)
  const eligiblePreferredProject = await findEligibleProject({
    user,
    purpose,
    query,
    projectId: historicalPreferredProjectId,
  })
  const preferredProject = cursor ? null : eligiblePreferredProject
  const preferredProjectId = eligiblePreferredProject?.id ?? null
  const rows = await withDb((db) => {
    let candidates = db
      .selectFrom('artifact_containers as c')
      .select(['c.id', 'c.name', 'c.base_visibility', 'c.updated_at'])
      .where('c.workspace_id', '=', user.workspaceId)
      .where(
        projectPlacementSql(
          user,
          sql.ref('c.id'),
          purpose === 'agent-approval',
        ),
      )
    if (query)
      candidates = candidates.where(
        sql<boolean>`instr(lower(c.name), lower(${query})) > 0`,
      )
    if (preferredProjectId)
      candidates = candidates.where('c.id', '!=', preferredProjectId)
    if (cursor)
      candidates =
        candidates.where(sql<boolean>`(c.name COLLATE NOCASE > ${cursor.name} COLLATE NOCASE
      OR (c.name COLLATE NOCASE = ${cursor.name} COLLATE NOCASE AND c.id > ${cursor.id}))`)
    return candidates
      .orderBy(sql`c.name COLLATE NOCASE`)
      .orderBy('c.id')
      .limit(PROJECT_CANDIDATE_PAGE_SIZE + 1)
      .execute()
  })
  const ordinaryPageSize =
    preferredProject === null
      ? PROJECT_CANDIDATE_PAGE_SIZE
      : PROJECT_CANDIDATE_PAGE_SIZE - 1
  const visible = rows.slice(0, ordinaryPageSize)
  const last = visible.at(-1)
  const effects =
    purpose === 'app-destination'
      ? await withDb((db) =>
          projectShareEffects(
            db,
            visible.map(({ id }) => id),
          ),
        )
      : new Map<string, ShareEffects>()
  return {
    projects: [
      ...(preferredProject ? [preferredProject] : []),
      ...visible.map((row) => ({
        id: row.id,
        name: row.name,
        baseVisibility: row.base_visibility,
        updatedAt: row.updated_at,
        ...(effects.has(row.id) ? { effects: effects.get(row.id) } : {}),
      })),
    ],
    preferredProject,
    nextCursor:
      rows.length > ordinaryPageSize && last
        ? encodeCursor({
            purpose,
            query,
            name: last.name,
            id: last.id,
            preferredProjectId,
          })
        : null,
  }
}

async function findPreferredProjectId(
  user: SessionUser,
  purpose: ProjectCandidatePurpose,
): Promise<string | null> {
  if (purpose === 'app-destination') return null
  if (purpose === 'agent-approval') {
    const row = await env.DB.prepare(
      `SELECT project_id
         FROM cli_family_authorities
        WHERE user_id = ? AND workspace_id = ? AND preset = 'agent'
          AND approved_at IS NOT NULL AND project_id IS NOT NULL
        ORDER BY approved_at DESC, created_at DESC, family_id DESC
        LIMIT 1`,
    )
      .bind(user.id, user.workspaceId)
      .first<{ project_id: string }>()
    return row?.project_id ?? null
  }

  const row = await env.DB.prepare(
    `SELECT json_extract(a.payload, '$.project_id') AS project_id
       FROM activities a
      WHERE a.workspace_id = ? AND a.actor_user_id = ?
        AND a.type = 'bot.create' AND json_valid(a.payload)
        AND EXISTS (
          SELECT 1 FROM cli_family_authorities fa
          WHERE fa.user_id = a.subject_id AND fa.preset = 'agent'
            AND fa.status = 'active'
            AND fa.approved_at IS NOT NULL
            AND fa.project_id = json_extract(a.payload, '$.project_id')
        )
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 1`,
  )
    .bind(user.workspaceId, user.id)
    .first<{ project_id: string }>()
  return row?.project_id ?? null
}

async function findEligibleProject(input: {
  user: SessionUser
  purpose: ProjectCandidatePurpose
  query: string
  projectId: string | null
}): Promise<ProjectCandidate | null> {
  const { user, purpose, query, projectId } = input
  if (!projectId) return null
  const row = await withDb((db) => {
    let candidate = db
      .selectFrom('artifact_containers as c')
      .select(['c.id', 'c.name', 'c.base_visibility', 'c.updated_at'])
      .where('c.id', '=', projectId)
      .where('c.workspace_id', '=', user.workspaceId)
      .where(
        projectPlacementSql(
          user,
          sql.ref('c.id'),
          purpose === 'agent-approval',
        ),
      )
    if (query)
      candidate = candidate.where(
        sql<boolean>`instr(lower(c.name), lower(${query})) > 0`,
      )
    return candidate.executeTakeFirst()
  })
  return row
    ? {
        id: row.id,
        name: row.name,
        baseVisibility: row.base_visibility,
        updatedAt: row.updated_at,
      }
    : null
}
