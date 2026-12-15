import {
  parseSubmission,
  report,
  type FormError,
  type Submission,
} from '@conform-to/react/future'
import { data, redirect, type RouterContextProvider } from 'react-router'
import type { TKey } from '~/i18n/messages'
import { isFlagOn } from '~/lib/feature-flags.server'
import { validateForm } from '~/lib/forms'
import {
  readSkillPostedCookie,
  skillPostedCookie,
} from '~/lib/skill-posted-notice.server'
import {
  isSkillSourceProblem,
  SKILL_PUBLISH_INTENT,
  SKILL_SOURCE_MAX,
  SKILL_SOURCE_PROBLEM_KEYS,
  skillSourceFormSchema,
  type SkillPosted,
  type SkillPublishRefusal,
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
import { skillsAtPlaces } from '~/services/skill/skill-existing.server'
import { skillSourceName } from '~/services/skill/github-folder.server'
import {
  skillPageDetails,
  type SkillPageDetails,
} from '~/services/skill/skill-page.server'
import {
  previewSkillSource,
  publishSkillFromSource,
  type PublishFromSourceResult,
} from '~/services/skill/skill-source.server'
import type { SkillManifestReason } from '~/services/skill/skill-manifest.server'
import { followsSourcesByDefault } from '~/services/skill/workspace-skill-settings.server'
import {
  chooseOfficialSkill,
  officialSkillsOf,
  type OfficialSkill,
} from '~/services/skill/skill-official.server'
import { SKILL_STARTERS } from '~/lib/skill-starters'
import {
  OFFICIAL_SKILL_INTENT,
  type OfficialSkillRefusal,
} from './skill-starters'

export type SkillsPageData = {
  catalog: SkillCatalog
  officials: OfficialSkill[]
  canAdd: boolean
}

export type SkillDetailPageData = {
  skill: SkillCatalogEntry
  chain: SkillDefaultChain
  asks: SkillAskPlace[]
  made: SkillMadeArtifact[]
  skillMd: { text: string; truncated: boolean } | null
  page: SkillPageDetails
  posted: SkillPosted | null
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
  const catalog = await skillCatalog(createDb(), { user, agent: null })
  const { officials, others } = officialSkillsOf(catalog)
  return {
    catalog: { ...catalog, skills: others },
    officials,
    canAdd: user.selfUploadEnabled === true,
  }
}

const OFFICIAL_REFUSALS = {
  'self-upload-disabled': 403,
  'official-failed': 409,
  failed: 409,
} as const satisfies Record<OfficialSkillRefusal, number>

export async function applyOfficialSkill(
  context: Readonly<RouterContextProvider>,
  form: FormData,
) {
  const user = await requireSkills(context)
  const starter = SKILL_STARTERS.find(
    (candidate) => candidate.id === form.get('starter'),
  )
  if (!starter) throw new Response('Bad request', { status: 400 })
  const ctx = context.get(ctxContext)
  const result = await chooseOfficialSkill(
    createDb(),
    user,
    starter,
    (promise) => ctx.waitUntil(promise),
  )
  if (result.kind === 'ok')
    return data({
      ok: true as const,
      intent: OFFICIAL_SKILL_INTENT,
      code: 'used' as const,
      created: result.created,
    })
  const code: OfficialSkillRefusal =
    result.kind === 'self-upload-disabled' || result.kind === 'official-failed'
      ? result.kind
      : 'failed'
  return data(
    { ok: false as const, intent: OFFICIAL_SKILL_INTENT, code },
    { status: OFFICIAL_REFUSALS[code] },
  )
}

function postedHere(
  skill: SkillCatalogEntry,
  posted: SkillPosted | null,
): SkillPosted | null {
  if (!posted || !skill.mine) return null
  return posted.kind !== 'version' || posted.number === skill.version
    ? posted
    : null
}

export async function loadSkillDetailPage(
  context: Readonly<RouterContextProvider>,
  skillId: string | undefined,
  request: Request,
) {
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
  const notice = await readSkillPostedCookie(request, skillId)
  return data<SkillDetailPageData>(
    {
      skill: detail.skill,
      chain: detail.chain,
      asks: detail.asks,
      made: detail.made,
      skillMd: detail.skillMd,
      page,
      posted: postedHere(detail.skill, notice?.posted ?? null),
    },
    notice ? { headers: { 'Set-Cookie': notice.clearCookie } } : {},
  )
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
  const [followsByDefault, placements] = await Promise.all([
    followsSourcesByDefault(db, user.workspaceId),
    listPlacementProjects(db, user.workspaceId, user),
  ])
  const projects = placements.map((project) => ({
    id: project.id,
    name: project.name,
  }))
  return {
    ok: true,
    skill: {
      name: preview.name,
      description: preview.description,
      fileCount: preview.fileCount,
      scriptCount: preview.scriptCount,
      source: skillSourceName(preview.folder),
    },
    followsByDefault,
    projects,
    existing: await skillsAtPlaces(db, user, {
      name: preview.name,
      folder: preview.folder,
      folderSha256: preview.folderSha256,
      projects,
    }),
  }
}

function sourceProblemOf(
  result: Exclude<PublishFromSourceResult, { kind: 'ok' }>,
): SkillSourceProblem | null {
  if (result.kind === 'invalid-skill') return SKILL_MD_PROBLEMS[result.reason]
  return isSkillSourceProblem(result.kind) ? result.kind : null
}

function invalid(submission: Submission, error: FormError<TKey[]> | null) {
  return data(
    { intent: 'publish', result: report(submission, { error }) },
    { status: 400 },
  )
}

function refused(code: SkillPublishRefusal, status: number) {
  return data({ ok: false, code, intent: 'publish' }, { status })
}

export async function publishSkillSource(
  context: Readonly<RouterContextProvider>,
  form: FormData,
) {
  const user = await requireSkills(context)
  if (form.get('intent') !== SKILL_PUBLISH_INTENT)
    throw new Response('Bad request', { status: 400 })
  const submission = parseSubmission(form)
  const { error, value } = validateForm(
    skillSourceFormSchema,
    submission.payload,
  )
  if (!value) return invalid(submission, error)
  const ctx = context.get(ctxContext)
  const published = await publishSkillFromSource(createDb(), user, {
    source: value.source,
    containerId: value.projectId === '' ? null : value.projectId,
    skillId: null,
    follow: value.follow === undefined ? null : value.follow === 'follow',
    waitUntil: (promise) => ctx.waitUntil(promise),
  })
  if (published.kind === 'ok')
    throw redirect(`/skills/${published.id}`, {
      headers: {
        'Set-Cookie': await skillPostedCookie(published.id, published),
      },
    })
  const problem = sourceProblemOf(published)
  if (problem)
    return invalid(submission, {
      formErrors: [],
      fieldErrors: { source: [SKILL_SOURCE_PROBLEM_KEYS[problem]] },
    })
  if (published.kind === 'invalid-container')
    return invalid(submission, {
      formErrors: [],
      fieldErrors: { projectId: ['skills.publish.problem.invalidContainer'] },
    })
  if (published.kind === 'self-upload-disabled')
    return refused('self-upload-disabled', 403)
  return refused(
    published.kind === 'key-kind-mismatch' ||
      published.kind === 'key-target-moved'
      ? published.kind
      : 'failed',
    409,
  )
}
