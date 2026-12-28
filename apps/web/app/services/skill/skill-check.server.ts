import {
  CLI_FOLLOWED_SKILL_HEADER,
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
import type { DB } from '~/types/db'
import {
  SKILL_READ_WINDOW_MS,
  checkSkill,
  type SkillDecision,
} from './skill-check'
import { skillToFollow, type SkillReader } from './skill-read.server'

export type SkillWriter = SkillReader & { followed?: string | undefined }

export function cliSkillWriter(
  user: SessionUser,
  authority: CliAuthority | null,
  request: Request,
): SkillWriter | null {
  return authority === null ||
    request.headers.get(CLI_WITHOUT_SKILL_HEADER) === '1'
    ? null
    : {
        user,
        surface: 'cli',
        agent: cliAgentAuthority(authority),
        followed: request.headers.get(CLI_FOLLOWED_SKILL_HEADER) ?? undefined,
      }
}

export async function recordSkillCheck(
  db: Kysely<DB>,
  writer: SkillWriter | null,
  shared: {
    artifactId: string
    versionId: string
    withoutSkill?: boolean
  },
): Promise<SkillCheck | null> {
  if (writer === null || shared.withoutSkill) return null
  try {
    if (!(await isFlagOn('skills', { workspaceId: writer.user.workspaceId })))
      return null
    const sharedAt = nowIso()
    const [decisions, toFollow] = await Promise.all([
      skillDecisions(db, writer.user.id, writer.followed ?? null),
      skillToFollow(db, writer, {
        artifactId: shared.artifactId,
        beforeVersionId: shared.versionId,
      }),
    ])
    const { read, check } = checkSkill({
      sharedAt,
      agentProfileId: writer.agent?.agentProfileId ?? null,
      followed: writer.followed ?? null,
      decisions,
      expected:
        toFollow.kind === 'ok'
          ? {
              from:
                toFollow.source === 'artifact' ? 'previous_version' : 'default',
              skill: {
                skillId: toFollow.skill.id,
                name: toFollow.skill.name,
                versionId: toFollow.skill.version.id,
                version: toFollow.skill.version.number,
              },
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

async function skillDecisions(
  db: Kysely<DB>,
  userId: string,
  followed: string | null,
): Promise<SkillDecision[]> {
  const since = isoMsAgo(SKILL_READ_WINDOW_MS)
  const [reads, declines] = await Promise.all([
    db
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
        'skill_reads.choice',
        'skill_reads.skill_shareable_id',
        'skill_reads.version_id',
        'versions.number',
        'skill_versions.name',
      ])
      .where('skill_reads.user_id', '=', userId)
      .where((eb) =>
        followed === null
          ? eb('skill_reads.read_at', '>=', since)
          : eb.or([
              eb('skill_reads.skill_shareable_id', '=', followed),
              eb('skill_versions.name', '=', followed),
            ]),
      )
      .orderBy('skill_reads.read_at', 'desc')
      .limit(100)
      .execute(),
    db
      .selectFrom('skill_declines')
      .select(['id', 'agent_profile_id', 'declined_at'])
      .where('user_id', '=', userId)
      .where('declined_at', '>=', since)
      .orderBy('declined_at', 'desc')
      .limit(100)
      .execute(),
  ])
  return [
    ...reads.flatMap((row): SkillDecision[] =>
      row.number === null
        ? []
        : [
            {
              kind: 'read',
              id: row.id,
              agentProfileId: row.agent_profile_id,
              at: row.read_at,
              choice: row.choice,
              skill: {
                skillId: row.skill_shareable_id,
                name: row.name,
                versionId: row.version_id,
                version: row.number,
              },
            },
          ],
    ),
    ...declines.map((row): SkillDecision => ({
      kind: 'declined',
      id: row.id,
      agentProfileId: row.agent_profile_id,
      at: row.declined_at,
    })),
  ]
}
