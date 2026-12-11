import {
  CLI_WITHOUT_SKILL_HEADER,
  type SkillCheck,
} from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import {
  cliAgentAuthority,
  type CliAuthority,
} from '~/lib/cli-authority-policy'
import { isoMsAgo, nowIso } from '~/lib/datetime'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { isFlagOn } from '~/lib/feature-flags.server'
import type { SessionUser } from '~/lib/user'
import { openShareable } from '~/modules/access'
import type { DB } from '~/types/db'
import {
  SKILL_READ_WINDOW_MS,
  checkSkill,
  type SkillReadCandidate,
} from './skill-check'
import { resolveDefaultSkill, type SkillReader } from './skill-read.server'

export function cliSkillWriter(
  user: SessionUser,
  authority: CliAuthority | null,
  request: Request,
): SkillReader | null {
  return authority === null ||
    request.headers.get(CLI_WITHOUT_SKILL_HEADER) === '1'
    ? null
    : { user, surface: 'cli', agent: cliAgentAuthority(authority) }
}

export async function recordSkillCheck(
  db: Kysely<DB>,
  writer: SkillReader | null,
  shared: { artifactId: string; versionId: string; withoutSkill?: boolean },
): Promise<SkillCheck | null> {
  if (writer === null || shared.withoutSkill) return null
  try {
    if (!(await isFlagOn('skills', { workspaceId: writer.user.workspaceId })))
      return null
    const sharedAt = nowIso()
    const [projectId, reads] = await Promise.all([
      fileProjectId(db, writer.user.id, shared.artifactId, sharedAt),
      recentSkillReads(db, writer.user.id),
    ])
    const destination = await resolveDefaultSkill(db, writer, projectId)
    const { read, check } = checkSkill({
      sharedAt,
      agentProfileId: writer.agent?.agentProfileId ?? null,
      reads,
      expected:
        destination.kind === 'ok'
          ? {
              skillId: destination.skill.id,
              name: destination.skill.name,
              versionId: destination.skill.version.id,
              version: destination.skill.version.number,
            }
          : null,
      shared: {
        surface: writer.surface,
        artifactId: shared.artifactId,
        versionId: shared.versionId,
      },
    })
    if (read)
      await db
        .insertInto('version_skills')
        .values({
          version_id: shared.versionId,
          skill_shareable_id: read.skill.skillId,
          skill_version_id: read.skill.versionId,
          source: 'read',
          matched_read_id: read.id,
        })
        .onConflict((conflict) => conflict.column('version_id').doNothing())
        .execute()
    return check
  } catch (error) {
    logErrorDiagnostic('skill_check_failed', error, {
      shareable_id: shared.artifactId,
    })
    return null
  }
}

async function fileProjectId(
  db: Kysely<DB>,
  userId: string,
  artifactId: string,
  now: string,
): Promise<string | null> {
  const opened = await openShareable(
    db,
    { shareableId: artifactId, viewerUserId: userId, now },
    (shareable) =>
      shareable
        .innerJoin(
          'artifact_containers',
          'artifact_containers.id',
          'shareables.container_id',
        )
        .select(['artifact_containers.id', 'artifact_containers.kind']),
  )
  return opened.kind === 'open' && opened.shareable.kind === 'project'
    ? opened.shareable.id
    : null
}

async function recentSkillReads(
  db: Kysely<DB>,
  userId: string,
): Promise<SkillReadCandidate[]> {
  const rows = await db
    .selectFrom('skill_reads')
    .innerJoin('versions', 'versions.id', 'skill_reads.version_id')
    .innerJoin(
      'skill_versions',
      'skill_versions.version_id',
      'skill_reads.version_id',
    )
    .select([
      'skill_reads.id',
      'skill_reads.agent_profile_id',
      'skill_reads.read_at',
      'skill_reads.skill_shareable_id',
      'skill_reads.version_id',
      'versions.number',
      'skill_versions.name',
    ])
    .where('skill_reads.user_id', '=', userId)
    .where('skill_reads.read_at', '>=', isoMsAgo(SKILL_READ_WINDOW_MS))
    .orderBy('skill_reads.read_at', 'desc')
    .limit(100)
    .execute()
  return rows.flatMap((row) =>
    row.number === null
      ? []
      : [
          {
            id: row.id,
            agentProfileId: row.agent_profile_id,
            readAt: row.read_at,
            skill: {
              skillId: row.skill_shareable_id,
              name: row.name,
              versionId: row.version_id,
              version: row.number,
            },
          },
        ],
  )
}
