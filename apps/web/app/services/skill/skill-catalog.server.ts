import { sql, type Kysely } from 'kysely'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { nowIso } from '~/lib/datetime'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import type { Visibility } from '~/lib/shareable-types'
import type { SessionUser } from '~/lib/user'
import {
  projectActionAllowedSql,
  visibleShareableSql,
  visibleShareables,
  type ShareableScope,
} from '~/modules/access'
import type { DB } from '~/types/db'
import { isSkillScript } from './skill-run-policy.server'
import { skillEntrypointText } from './skill-read.server'

type SkillRef = { id: string; name: string; title: string }

type SkillProject = { id: string; name: string }

export type SkillAudience =
  | { kind: 'workspace' }
  | { kind: 'project'; project: SkillProject | null }
  | { kind: 'people' }
  | { kind: 'only_owner'; mine: boolean }
  | { kind: 'link' }

export type SkillDefaultPlace =
  | { kind: 'workspace' }
  | { kind: 'user' }
  | { kind: 'project'; project: SkillProject }

export type SkillCatalogEntry = SkillRef & {
  description: string
  visibility: Visibility
  version: number
  updatedAt: string
  hasScripts: boolean
  mine: boolean
  audience: SkillAudience
  defaults: SkillDefaultPlace[]
  madeCount: number
}

export type SkillDefaultChain = {
  user: SkillRef | null
  workspace: SkillRef | null
  effective: 'user' | 'workspace' | null
}

export type SkillCatalog = {
  skills: SkillCatalogEntry[]
  chain: SkillDefaultChain
}

export type SkillMadeArtifact = {
  id: string
  title: string
  visibility: Visibility
  madeAt: string
  madeBy: string | null
  skillVersion: number
}

export type SkillAskPlace =
  | { kind: 'named' }
  | { kind: 'project'; project: SkillProject }
  | { kind: 'fallback' }

export type SkillCatalogDetail = {
  skill: SkillCatalogEntry
  versionId: string
  chain: SkillDefaultChain
  asks: SkillAskPlace[]
  made: SkillMadeArtifact[]
  skillMd: { text: string; truncated: boolean } | null
}

export type SkillCatalogViewer = {
  user: SessionUser
  agent: Extract<CliAuthority, { kind: 'agent' }> | null
}

const MADE_SHOWN = 6
const MADE_SCAN = 60
const PREVIEW_LINES = 24
const PREVIEW_CHARS = 2400

function skillScope(viewer: SkillCatalogViewer): ShareableScope {
  return {
    kind: 'workspace',
    viewerUserId: viewer.user.id,
    workspaceId: viewer.user.workspaceId,
  }
}

function visibleTo(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  scope: ShareableScope,
  now: string,
) {
  const query = visibleShareables(db, scope, now)
  return viewer.agent
    ? query.where(
        visibleShareableSql(
          {
            kind: 'agent',
            viewerUserId: viewer.user.id,
            authority: viewer.agent,
          },
          now,
        ),
      )
    : query
}

function visibleSkills(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  now: string,
) {
  return visibleTo(db, viewer, skillScope(viewer), now)
    .innerJoin(
      'skill_versions',
      'skill_versions.version_id',
      'shareables.current_version_id',
    )
    .where('shareables.artifact_kind', '=', 'skill')
}

export async function skillCatalog(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
): Promise<SkillCatalog> {
  return await loadCatalog(db, viewer, null)
}

export async function skillCatalogDetail(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  skillId: string,
): Promise<SkillCatalogDetail | null> {
  const [catalog, current] = await Promise.all([
    loadCatalog(db, viewer, skillId),
    visibleSkills(db, viewer, nowIso())
      .select('shareables.current_version_id')
      .where('shareables.id', '=', skillId)
      .executeTakeFirst(),
  ])
  const skill = catalog.skills[0]
  const versionId = current?.current_version_id
  if (!skill || !versionId) return null
  const [made, skillMd] = await Promise.all([
    madeArtifacts(db, viewer, skillId),
    skillMdPreview(db, viewer, skillId),
  ])
  return {
    skill,
    versionId,
    chain: catalog.chain,
    asks: askPlaces(skill, catalog.chain),
    made,
    skillMd,
  }
}

function askPlaces(
  skill: SkillCatalogEntry,
  chain: SkillDefaultChain,
): SkillAskPlace[] {
  const fallback =
    chain.effective === null ? null : (chain[chain.effective]?.id ?? null)
  return [
    { kind: 'named' },
    ...skill.defaults.flatMap((place): SkillAskPlace[] =>
      place.kind === 'project'
        ? [{ kind: 'project', project: place.project }]
        : [],
    ),
    ...(fallback === skill.id ? [{ kind: 'fallback' as const }] : []),
  ]
}

async function loadCatalog(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  onlySkillId: string | null,
): Promise<SkillCatalog> {
  const now = nowIso()
  const [rows, files, projectDefaults, own, workspace, made] =
    await Promise.all([
      visibleSkills(db, viewer, now)
        .innerJoin('versions', 'versions.id', 'shareables.current_version_id')
        .innerJoin('users as viewer', (join) =>
          join.on('viewer.id', '=', viewer.user.id),
        )
        .leftJoin('artifact_containers as project', (join) =>
          join
            .onRef('project.id', '=', 'shareables.container_id')
            .on('project.kind', '=', 'project'),
        )
        .select([
          'shareables.id',
          'skill_versions.name',
          displayTitleSql('shareables').as('title'),
          'skill_versions.description',
          'shareables.visibility',
          'shareables.owner_user_id',
          'shareables.updated_at',
          'versions.number',
          'versions.published_at',
          'project.id as project_id',
          'project.name as project_name',
          sql<number>`CASE WHEN project.id IS NOT NULL AND ${projectActionAllowedSql('project', { row: 'viewer' }, 'project.view')} THEN 1 ELSE 0 END`.as(
            'project_visible',
          ),
          sql<number>`EXISTS (SELECT 1 FROM shareable_grants WHERE shareable_grants.shareable_id = shareables.id)`.as(
            'has_grants',
          ),
        ])
        .$if(onlySkillId !== null, (query) =>
          query.where('shareables.id', '=', onlySkillId!),
        )
        .orderBy('skill_versions.name')
        .orderBy('shareables.id')
        .execute(),
      visibleSkills(db, viewer, now)
        .innerJoin(
          'version_files',
          'version_files.version_id',
          'shareables.current_version_id',
        )
        .select(['shareables.id', 'version_files.path'])
        .$if(onlySkillId !== null, (query) =>
          query.where('shareables.id', '=', onlySkillId!),
        )
        .execute(),
      visibleSkills(db, viewer, now)
        .innerJoin(
          'project_default_skills',
          'project_default_skills.skill_shareable_id',
          'shareables.id',
        )
        .innerJoin(
          'artifact_containers as project',
          'project.id',
          'project_default_skills.project_container_id',
        )
        .innerJoin('users as viewer', (join) =>
          join.on('viewer.id', '=', viewer.user.id),
        )
        .select(['shareables.id', 'project.id as project_id', 'project.name'])
        .where('project.kind', '=', 'project')
        .where('project.archived_at', 'is', null)
        .where(
          projectActionAllowedSql('project', { row: 'viewer' }, 'project.view'),
        )
        .$if(onlySkillId !== null, (query) =>
          query.where('shareables.id', '=', onlySkillId!),
        )
        .orderBy('project.name')
        .orderBy('project.id')
        .execute(),
      defaultSkillRef(
        db,
        viewer,
        now,
        db
          .selectFrom('user_default_skills')
          .select('skill_shareable_id')
          .where('user_id', '=', viewer.user.id)
          .where('workspace_id', '=', viewer.user.workspaceId)
          .executeTakeFirst()
          .then((row) => row?.skill_shareable_id ?? null),
      ),
      defaultSkillRef(
        db,
        viewer,
        now,
        db
          .selectFrom('workspace_skill_settings')
          .select('default_skill_shareable_id')
          .where('workspace_id', '=', viewer.user.workspaceId)
          .executeTakeFirst()
          .then((row) => row?.default_skill_shareable_id ?? null),
      ),
      madeCounts(db, viewer, now, onlySkillId),
    ])

  const scripts = new Set(
    files.filter((file) => isSkillScript(file.path)).map((file) => file.id),
  )
  const projectsBySkill = new Map<string, SkillProject[]>()
  for (const row of projectDefaults) {
    const list = projectsBySkill.get(row.id) ?? []
    list.push({ id: row.project_id, name: row.name })
    projectsBySkill.set(row.id, list)
  }

  const skills = rows.flatMap((row): SkillCatalogEntry[] => {
    if (row.number === null) return []
    const defaults: SkillDefaultPlace[] = [
      ...(workspace?.id === row.id ? [{ kind: 'workspace' as const }] : []),
      ...(own?.id === row.id ? [{ kind: 'user' as const }] : []),
      ...(projectsBySkill.get(row.id) ?? []).map((project) => ({
        kind: 'project' as const,
        project,
      })),
    ]
    return [
      {
        id: row.id,
        name: row.name,
        title: row.title,
        description: row.description,
        visibility: row.visibility as Visibility,
        version: row.number,
        updatedAt: row.published_at ?? row.updated_at,
        hasScripts: scripts.has(row.id),
        mine: row.owner_user_id === viewer.user.id,
        audience: audienceOf(row, viewer.user.id),
        defaults,
        madeCount: made.get(row.id) ?? 0,
      },
    ]
  })

  return {
    skills,
    chain: {
      user: own,
      workspace,
      effective: own ? 'user' : workspace ? 'workspace' : null,
    },
  }
}

function audienceOf(
  row: {
    visibility: string
    owner_user_id: string
    project_id: string | null
    project_name: string | null
    project_visible: number
    has_grants: number
  },
  viewerUserId: string,
): SkillAudience {
  switch (row.visibility as Visibility) {
    case 'workspace':
      return { kind: 'workspace' }
    case 'link':
      return { kind: 'link' }
    case 'project':
      return {
        kind: 'project',
        project:
          row.project_visible === 1 && row.project_id && row.project_name
            ? { id: row.project_id, name: row.project_name }
            : null,
      }
    case 'private':
      return row.has_grants === 1
        ? { kind: 'people' }
        : { kind: 'only_owner', mine: row.owner_user_id === viewerUserId }
  }
}

async function defaultSkillRef(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  now: string,
  pending: Promise<string | null>,
): Promise<SkillRef | null> {
  const skillId = await pending
  if (skillId === null) return null
  const row = await visibleSkills(db, viewer, now)
    .select([
      'shareables.id',
      'skill_versions.name',
      displayTitleSql('shareables').as('title'),
    ])
    .where('shareables.id', '=', skillId)
    .executeTakeFirst()
  return row ?? null
}

function madeVersions(db: Kysely<DB>, viewer: SkillCatalogViewer, now: string) {
  return visibleTo(
    db,
    viewer,
    { kind: 'everywhere', viewerUserId: viewer.user.id },
    now,
  )
    .innerJoin('versions', 'versions.shareable_id', 'shareables.id')
    .innerJoin('version_skills', 'version_skills.version_id', 'versions.id')
    .where('versions.status', '=', 'published')
    .where('shareables.artifact_kind', '!=', 'skill')
}

async function madeCounts(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  now: string,
  onlySkillId: string | null,
): Promise<Map<string, number>> {
  const rows = await madeVersions(db, viewer, now)
    .select([
      'version_skills.skill_shareable_id',
      sql<number>`COUNT(DISTINCT shareables.id)`.as('made'),
    ])
    .$if(onlySkillId !== null, (query) =>
      query.where('version_skills.skill_shareable_id', '=', onlySkillId!),
    )
    .groupBy('version_skills.skill_shareable_id')
    .execute()
  return new Map(rows.map((row) => [row.skill_shareable_id, Number(row.made)]))
}

async function madeArtifacts(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  skillId: string,
): Promise<SkillMadeArtifact[]> {
  const rows = await madeVersions(db, viewer, nowIso())
    .innerJoin(
      'versions as skill_version',
      'skill_version.id',
      'version_skills.skill_version_id',
    )
    .leftJoin('users as maker', 'maker.id', 'versions.created_by_id')
    .select([
      'shareables.id',
      displayTitleSql('shareables').as('title'),
      'shareables.visibility',
      'versions.created_at',
      'versions.published_at',
      'maker.name as maker_name',
      'skill_version.number as skill_version',
    ])
    .where('version_skills.skill_shareable_id', '=', skillId)
    .orderBy('versions.created_at', 'desc')
    .orderBy('versions.id', 'desc')
    .limit(MADE_SCAN)
    .execute()
  const seen = new Set<string>()
  const made: SkillMadeArtifact[] = []
  for (const row of rows) {
    if (seen.has(row.id) || row.skill_version === null) continue
    seen.add(row.id)
    made.push({
      id: row.id,
      title: row.title,
      visibility: row.visibility as Visibility,
      madeAt: row.published_at ?? row.created_at,
      madeBy: row.maker_name,
      skillVersion: row.skill_version,
    })
    if (made.length === MADE_SHOWN) break
  }
  return made
}

async function skillMdPreview(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  skillId: string,
): Promise<SkillCatalogDetail['skillMd']> {
  const text = await skillEntrypointText(db, viewer, skillId)
  if (text === null) return null
  const body = text.replace(/^---\n[\s\S]*?\n---\n+/u, '')
  const lines = body.split('\n')
  let preview = lines.slice(0, PREVIEW_LINES).join('\n')
  if (preview.length > PREVIEW_CHARS) preview = preview.slice(0, PREVIEW_CHARS)
  return {
    text: preview.trimEnd(),
    truncated: preview.length < body.trimEnd().length,
  }
}
