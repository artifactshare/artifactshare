import { visibleVersionSql } from '~/modules/access'
import { sql, type Kysely } from 'kysely'
import type { ArtifactVersionSummary } from '@artifactshare/contract'
import { versionLogicalBytesSql } from '~/services/physical-storage.server'
import type { DB } from '~/types/db'

export type VersionSummaryArtifact = {
  id: string
  artifact_kind: string
  retain_versions: number | null
}

export async function loadArtifactVersionSummaries(
  db: Kysely<DB>,
  viewerUserId: string,
  artifacts: ReadonlyArray<VersionSummaryArtifact>,
) {
  if (artifacts.length === 0) return new Map<string, ArtifactVersionSummary>()
  const staticIds = artifacts
    .filter((artifact) => artifact.artifact_kind === 'static_site')
    .map((artifact) => artifact.id)
  const otherIds = artifacts
    .filter((artifact) => artifact.artifact_kind !== 'static_site')
    .map((artifact) => artifact.id)
  const rows = await db
    .selectFrom('versions as v')
    .select([
      'v.shareable_id',
      sql<number>`count(v.id)`.as('version_count'),
      sql<number>`coalesce(sum(${versionLogicalBytesSql('v')}), 0)`.as(
        'total_size_bytes',
      ),
    ])
    .where((eb) =>
      eb.or([
        ...(otherIds.length > 0 ? [eb('v.shareable_id', 'in', otherIds)] : []),
        ...(staticIds.length > 0
          ? [
              eb.and([
                eb('v.shareable_id', 'in', staticIds),
                eb('v.status', '=', 'published'),
                eb('v.published_at', 'is not', null),
              ]),
            ]
          : []),
      ]),
    )
    .where(visibleVersionSql(viewerUserId, 'v'))
    .groupBy('v.shareable_id')
    .execute()
  const counts = new Map(rows.map((row) => [row.shareable_id, row]))
  return new Map<string, ArtifactVersionSummary>(
    artifacts.map((artifact) => [
      artifact.id,
      {
        retain_versions: artifact.retain_versions,
        version_count: Number(counts.get(artifact.id)?.version_count ?? 0),
        total_size_bytes: Number(
          counts.get(artifact.id)?.total_size_bytes ?? 0,
        ),
      },
    ]),
  )
}
