import type { Kysely } from 'kysely'
import { nowIso } from '~/lib/datetime'
import {
  SKILL_ONLY_ME_PLACE,
  type SkillAtPlace,
  type SkillPlace,
} from '~/lib/skill-source-form'
import type { SessionUser } from '~/lib/user'
import { visibleShareables } from '~/modules/access'
import type { DB } from '~/types/db'
import {
  sameGitHubFolder,
  skillSourceName,
  type GitHubFolder,
} from './github-folder.server'
import { visibleSkills } from './skill-default-chain.server'

export async function skillsAtPlaces(
  db: Kysely<DB>,
  user: SessionUser,
  posted: {
    name: string
    folder: GitHubFolder
    folderSha256: string
    projects: ReadonlyArray<{ id: string; name: string }>
  },
): Promise<Record<string, SkillAtPlace>> {
  const now = nowIso()
  const ownKeys = db
    .selectFrom('artifact_keys as key')
    .where('key.owner_user_id', '=', user.id)
    .where('key.workspace_id', '=', user.workspaceId)
    .where('key.stable_key', '=', posted.name)
  const [keys, owned, skills] = await Promise.all([
    ownKeys
      .innerJoin('artifact_containers as place', 'place.id', 'key.container_id')
      .select([
        'key.shareable_id',
        'key.container_id',
        'place.kind as place_kind',
        'place.owner_user_id as place_owner_id',
      ])
      .execute(),
    visibleShareables(db, { kind: 'owned', viewerUserId: user.id }, now)
      .select([
        'shareables.id',
        'shareables.artifact_kind',
        'shareables.container_id',
      ])
      .where('shareables.id', 'in', ownKeys.select('key.shareable_id'))
      .execute(),
    visibleSkills(db, { user, agent: null }, now)
      .innerJoin('versions', 'versions.id', 'shareables.current_version_id')
      .innerJoin(
        'artifact_containers as place',
        'place.id',
        'shareables.container_id',
      )
      .leftJoin('users as owner', 'owner.id', 'shareables.owner_user_id')
      .leftJoin('skill_sources', 'skill_sources.shareable_id', 'shareables.id')
      .select([
        'shareables.id',
        'shareables.owner_user_id',
        'shareables.container_id',
        'shareables.updated_at',
        'place.kind as place_kind',
        'place.owner_user_id as place_owner_id',
        'owner.name as owner_name',
        'versions.number',
        'versions.published_at',
        'skill_versions.name',
        'skill_versions.folder_sha256',
        'skill_sources.repository',
        'skill_sources.path',
        'skill_sources.ref',
        'skill_sources.follows',
      ])
      .where((eb) =>
        eb.or([
          eb('shareables.id', 'in', ownKeys.select('key.shareable_id')),
          eb.and([
            eb('skill_versions.name', '=', posted.name),
            eb.or([
              eb('place.kind', '=', 'project'),
              eb.and([
                eb('place.kind', '=', 'inbox'),
                eb('place.owner_user_id', '=', user.id),
              ]),
            ]),
          ]),
        ]),
      )
      .orderBy('shareables.created_at')
      .execute(),
  ])

  const projectNames = new Map(posted.projects.map((p) => [p.id, p.name]))
  const placeOf = (container: {
    kind: string
    ownerId: string | null
    id: string
  }): string | null => {
    if (container.kind === 'inbox')
      return container.ownerId === user.id ? SKILL_ONLY_ME_PLACE : null
    return projectNames.has(container.id) ? container.id : null
  }
  const shownPlace = (place: string | null): SkillPlace => {
    if (place === SKILL_ONLY_ME_PLACE) return { kind: 'only-me' }
    const name = place === null ? undefined : projectNames.get(place)
    return place !== null && name !== undefined
      ? { kind: 'project', id: place, name }
      : { kind: 'elsewhere' }
  }
  const ownedById = new Map(owned.map((row) => [row.id, row]))
  const skillById = new Map(skills.map((skill) => [skill.id, skill]))
  const existing: Record<string, SkillAtPlace> = {}
  const at = (place: string) =>
    (existing[place] ??= {
      own: null,
      moved: null,
      blocked: null,
      separate: [],
    })

  for (const key of keys) {
    const place = placeOf({
      kind: key.place_kind,
      ownerId: key.place_owner_id,
      id: key.container_id,
    })
    if (place === null) continue
    const target = ownedById.get(key.shareable_id)
    const skill = skillById.get(key.shareable_id)
    if (!target) {
      at(place).blocked = 'key-target-moved'
    } else if (target.container_id !== key.container_id) {
      if (skill && target.artifact_kind === 'skill')
        at(place).moved = {
          id: skill.id,
          to: shownPlace(
            placeOf({
              kind: skill.place_kind,
              ownerId: skill.place_owner_id,
              id: skill.container_id,
            }),
          ),
        }
      else at(place).blocked = 'key-target-moved'
    } else if (target.artifact_kind !== 'skill') {
      at(place).blocked = 'key-kind-mismatch'
    } else if (skill && skill.number !== null) {
      const source = skill.repository
        ? {
            repository: skill.repository,
            path: skill.path ?? '',
            ref: skill.ref,
          }
        : null
      at(place).own = {
        id: skill.id,
        version: skill.number,
        updatedAt: skill.published_at ?? skill.updated_at,
        sameFiles: skill.folder_sha256 === posted.folderSha256,
        source: source ? skillSourceName(source) : null,
        sourceChanges: !source || !sameGitHubFolder(source, posted.folder),
        follows: source ? skill.follows === 1 : null,
      }
    }
  }

  for (const skill of skills) {
    const place = placeOf({
      kind: skill.place_kind,
      ownerId: skill.place_owner_id,
      id: skill.container_id,
    })
    if (place === null || skill.name !== posted.name) continue
    if (existing[place]?.own?.id === skill.id) continue
    at(place).separate.push({
      id: skill.id,
      ownerName: skill.owner_name,
      mine: skill.owner_user_id === user.id,
    })
  }
  return existing
}
