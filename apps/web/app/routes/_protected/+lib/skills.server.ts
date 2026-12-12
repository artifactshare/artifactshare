import type { RouterContextProvider } from 'react-router'
import { isFlagOn } from '~/lib/feature-flags.server'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  skillCatalog,
  skillCatalogDetail,
  type SkillAskPlace,
  type SkillCatalog,
  type SkillCatalogEntry,
  type SkillMadeArtifact,
} from '~/services/skill/skill-catalog.server'
import type { SkillDefaultChain } from '~/services/skill/skill-default-chain.server'
import {
  skillPageDetails,
  type SkillPageDetails,
} from '~/services/skill/skill-page.server'

export type SkillsPageData = { catalog: SkillCatalog }

export type SkillDetailPageData = {
  skill: SkillCatalogEntry
  chain: SkillDefaultChain
  asks: SkillAskPlace[]
  made: SkillMadeArtifact[]
  skillMd: { text: string; truncated: boolean } | null
  page: SkillPageDetails
}

async function requireSkills(context: Readonly<RouterContextProvider>) {
  const user = requireUser(context)
  if (!(await isFlagOn('skills', { workspaceId: user.workspaceId })))
    throw new Response('Not found', { status: 404 })
  return user
}

export async function loadSkillsPage(
  context: Readonly<RouterContextProvider>,
): Promise<SkillsPageData> {
  const user = await requireSkills(context)
  return { catalog: await skillCatalog(createDb(), { user, agent: null }) }
}

export async function loadSkillDetailPage(
  context: Readonly<RouterContextProvider>,
  skillId: string | undefined,
): Promise<SkillDetailPageData> {
  if (!skillId) throw new Response('Not found', { status: 404 })
  const user = await requireSkills(context)
  const db = createDb()
  const detail = await skillCatalogDetail(db, { user, agent: null }, skillId)
  if (!detail) throw new Response('Not found', { status: 404 })
  const page = await skillPageDetails(db, user, {
    id: skillId,
    versionId: detail.versionId,
  })
  if (!page) throw new Response('Not found', { status: 404 })
  return {
    skill: detail.skill,
    chain: detail.chain,
    asks: detail.asks,
    made: detail.made,
    skillMd: detail.skillMd,
    page,
  }
}

export async function loadSkillsAboutPage(
  context: Readonly<RouterContextProvider>,
): Promise<null> {
  await requireSkills(context)
  return null
}
