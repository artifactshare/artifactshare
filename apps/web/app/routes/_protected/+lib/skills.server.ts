import { redirect, type RouterContextProvider } from 'react-router'
import { z } from 'zod'
import { isFlagOn } from '~/lib/feature-flags.server'
import { parseForm } from '~/lib/form'
import {
  SKILL_SOURCE_MAX,
  type SkillSourceCheck,
  type SkillSourceProblem,
} from '~/lib/skill-source-form'
import { ctxContext, requireUser } from '~/middleware/context'
import { listPlacementProjects } from '~/modules/organize'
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
import {
  previewSkillSource,
  publishSkillFromSource,
  sourceProblemText,
} from '~/services/skill/skill-source.server'
import type { SkillManifestReason } from '~/services/skill/skill-manifest.server'
import { followsSourcesByDefault } from '~/services/skill/workspace-skill-settings.server'
import { SKILL_SOURCE_INTENTS } from './skill-source-form'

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

const SKILL_MD_PROBLEMS = {
  missing: 'skill-md-missing',
  frontmatter: 'skill-md-frontmatter',
  name: 'skill-md-name',
  description: 'skill-md-description',
} as const satisfies Record<SkillManifestReason, SkillSourceProblem>

export async function checkSkillSource(
  context: Readonly<RouterContextProvider>,
  source: string,
): Promise<SkillSourceCheck> {
  const user = await requireSkills(context)
  const preview =
    source.length > SKILL_SOURCE_MAX
      ? ({ kind: 'invalid-source' } as const)
      : await previewSkillSource(source)
  if (preview.kind !== 'ok')
    return {
      ok: false,
      problem:
        preview.kind === 'invalid-skill'
          ? SKILL_MD_PROBLEMS[preview.reason]
          : preview.kind,
    }
  const db = createDb()
  const [followsByDefault, projects] = await Promise.all([
    followsSourcesByDefault(db, user.workspaceId),
    listPlacementProjects(db, user.workspaceId, user),
  ])
  return {
    ok: true,
    skill: {
      name: preview.name,
      description: preview.description,
      fileCount: preview.fileCount,
      scriptCount: preview.scriptCount,
    },
    followsByDefault,
    projects: projects.map((project) => ({
      id: project.id,
      name: project.name,
    })),
  }
}

const SKILL_SOURCE_PROBLEMS = [
  'invalid-source',
  'repository-unavailable',
  'ref-not-found',
  'folder-not-found',
  'folder-too-large',
  'invalid-skill',
  'self-upload-disabled',
  'invalid-container',
  'key-kind-mismatch',
  'failed',
] as const

type SkillSourceProblemKind = (typeof SKILL_SOURCE_PROBLEMS)[number]

export type SkillSourceActionData =
  | {
      intent: 'preview'
      ok: true
      source: string
      skill: {
        name: string
        description: string
        fileCount: number
        scriptCount: number
      }
      followsByDefault: boolean
      projects: { id: string; name: string }[]
    }
  | {
      intent: 'preview' | 'publish'
      ok: false
      source: string
      problem: SkillSourceProblemKind
      detail: string
    }

const SkillSourceFormSchema = z.discriminatedUnion('intent', [
  z.object({
    intent: z.literal(SKILL_SOURCE_INTENTS.preview),
    source: z.string().trim().min(1).max(2048),
  }),
  z.object({
    intent: z.literal(SKILL_SOURCE_INTENTS.publish),
    source: z.string().trim().min(1).max(2048),
    follow: z.enum(['follow', 'pin']),
    projectId: z.string().default(''),
  }),
])

function problemOf(kind: string): SkillSourceProblemKind {
  return (SKILL_SOURCE_PROBLEMS as readonly string[]).includes(kind)
    ? (kind as SkillSourceProblemKind)
    : 'failed'
}

function problemDetail(
  result: Parameters<typeof sourceProblemText>[0],
): string {
  return result.kind === 'invalid-skill'
    ? `${result.path}: ${result.problem}`
    : sourceProblemText(result)
}

export async function skillSourceAction(
  context: Readonly<RouterContextProvider>,
  form: FormData,
): Promise<SkillSourceActionData> {
  const user = await requireSkills(context)
  const fields = parseForm(form, SkillSourceFormSchema)
  if (!fields) throw new Response('Bad request', { status: 400 })
  const db = createDb()
  if (fields.intent === SKILL_SOURCE_INTENTS.preview) {
    const preview = await previewSkillSource(fields.source)
    if (preview.kind !== 'ok')
      return {
        intent: 'preview',
        ok: false,
        source: fields.source,
        problem: problemOf(preview.kind),
        detail: problemDetail(preview),
      }
    const [followsByDefault, projects] = await Promise.all([
      followsSourcesByDefault(db, user.workspaceId),
      listPlacementProjects(db, user.workspaceId, user),
    ])
    return {
      intent: 'preview',
      ok: true,
      source: fields.source,
      skill: {
        name: preview.name,
        description: preview.description,
        fileCount: preview.fileCount,
        scriptCount: preview.scriptCount,
      },
      followsByDefault,
      projects: projects.map((project) => ({
        id: project.id,
        name: project.name,
      })),
    }
  }
  const ctx = context.get(ctxContext)
  const published = await publishSkillFromSource(db, user, {
    source: fields.source,
    containerId: fields.projectId === '' ? null : fields.projectId,
    skillId: null,
    follow: fields.follow === 'follow',
    waitUntil: (promise) => ctx.waitUntil(promise),
  })
  if (published.kind === 'ok') throw redirect(`/skills/${published.id}`)
  return {
    intent: 'publish',
    ok: false,
    source: fields.source,
    problem: problemOf(published.kind),
    detail: problemDetail(published),
  }
}
