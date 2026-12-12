import type {
  SkillAsk,
  SkillListEntry,
  SkillListResponse,
  SkillShowResponse,
} from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import { devAppPort, isProduction, shareableUrl } from '~/lib/hosts'
import type {
  SkillCatalog,
  SkillCatalogDetail,
  SkillCatalogEntry,
} from './skill-catalog.server'

function urlOf(origin: string, id: string, visibility: string): string {
  return shareableUrl(
    origin,
    id,
    visibility,
    isProduction(env),
    devAppPort(env),
  )
}

function entryBody(entry: SkillCatalogEntry, origin: string): SkillListEntry {
  return {
    id: entry.id,
    name: entry.name,
    title: entry.title,
    description: entry.description,
    url: urlOf(origin, entry.id, entry.visibility),
    version: entry.version,
    updated_at: entry.updatedAt,
    audience: entry.audience,
    defaults: entry.defaults,
    made_count: entry.madeCount,
    has_scripts: entry.hasScripts,
    mine: entry.mine,
  }
}

export function skillListBody(
  catalog: SkillCatalog,
  origin: string,
): SkillListResponse {
  return {
    skills: catalog.skills.map((entry) => entryBody(entry, origin)),
    default_chain: catalog.chain,
  }
}

export function skillAsks(detail: SkillCatalogDetail): SkillAsk[] {
  const { skill, chain } = detail
  const fallback =
    chain.effective === null ? null : (chain[chain.effective]?.id ?? null)
  return [
    {
      prompt: `Use the ${skill.title} skill to make <what you need> as HTML`,
      when: 'Anywhere: naming the skill makes your AI use it even where it is not the default.',
    },
    ...skill.defaults.flatMap((place) =>
      place.kind === 'project'
        ? [
            {
              prompt: 'Make <what you need> as HTML',
              when: `When you post to the project "${place.project.name}", whose default is this skill.`,
            },
          ]
        : [],
    ),
    ...(fallback === skill.id
      ? [
          {
            prompt: 'Make <what you need> as HTML',
            when: 'When the project you post to has no default, or you post outside a project.',
          },
        ]
      : []),
  ]
}

export function skillShowBody(
  detail: SkillCatalogDetail,
  origin: string,
): SkillShowResponse {
  return {
    skill: entryBody(detail.skill, origin),
    default_chain: detail.chain,
    asks: skillAsks(detail),
    made: detail.made.map((made) => ({
      id: made.id,
      title: made.title,
      url: urlOf(origin, made.id, made.visibility),
      made_at: made.madeAt,
      made_by: made.madeBy,
      skill_version: made.skillVersion,
    })),
  }
}
