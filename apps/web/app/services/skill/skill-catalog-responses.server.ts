import type {
  SkillAsk,
  SkillListEntry,
  SkillListResponse,
  SkillShowResponse,
} from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import {
  devAppPort,
  isProduction,
  shareableUrl,
  skillPageUrl,
} from '~/lib/hosts'
import { MESSAGES } from '~/i18n/messages'
import { skillStarter } from '~/lib/skill-starters'
import { officialSkillsOf } from './skill-official.server'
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
    url: skillPageUrl(origin, entry.id),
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
    officials: officialSkillsOf(catalog).officials.map((official) => {
      const starter = skillStarter(official.starter)
      return {
        id: starter.id,
        title: MESSAGES.en[starter.title],
        description: MESSAGES.en[starter.description],
        skill_id: official.instance?.id ?? null,
      }
    }),
  }
}

function skillAsks(detail: SkillCatalogDetail): SkillAsk[] {
  return detail.asks.map((place): SkillAsk => {
    switch (place.kind) {
      case 'named':
        return {
          prompt: `Use the ${detail.skill.title} skill to make <what you need> as HTML`,
          when: 'Anywhere: naming the skill makes your AI use it even where it is not the default.',
        }
      case 'project':
        return {
          prompt: 'Make <what you need> as HTML',
          when: `When you post to the project "${place.project.name}", whose default is this skill.`,
        }
      case 'fallback':
        return {
          prompt: 'Make <what you need> as HTML',
          when: 'When the project you post to has no default, or you post outside a project.',
        }
    }
  })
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
