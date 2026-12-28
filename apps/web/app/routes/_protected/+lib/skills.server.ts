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
import type { SkillAiSetup } from '~/lib/skill-ai-setup'
import {
  isSkillSourceProblem,
  SKILL_PUBLISH_INTENT,
  SKILL_SOURCE_MAX,
  SKILL_SOURCE_PROBLEM_KEYS,
  skillSourceFormSchema,
  type SkillPosted,
  type SkillPublishRefusal,
  type SkillRepositorySuggestions,
  type SkillSourceCheck,
  type SkillSourceProblem,
} from '~/lib/skill-source-form'
import { ctxContext, requireUser } from '~/middleware/context'
import { listPlacementProjects } from '~/modules/organize'
import { createDb } from '~/services/db.server'
import { gitHubAppForWorkspace } from '~/services/github-app/github-app-env.server'
import { workspaceRepositorySuggestions } from '~/services/github-app/github-installations.server'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import {
  skillCatalog,
  skillCatalogDetail,
  type SkillAskPlace,
  type SkillCatalog,
  type SkillCatalogEntry,
  type SkillMadeArtifact,
} from '~/services/skill/skill-catalog.server'
import { skillAiSetup } from '~/services/skill/skill-ai-setup.server'
import type { SkillDefaultChain } from '~/services/skill/skill-default-chain.server'
import { skillsAtPlaces } from '~/services/skill/skill-existing.server'
import { skillSourceName } from '~/services/skill/github-folder.server'
import {
  skillFileView,
  skillPageDetails,
  type SkillFileView,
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
  markChainOfficial,
  officialIdsOf,
  officialSkillsOf,
  type OfficialSkill,
} from '~/services/skill/skill-official.server'
import { starterOfId, type SkillStarterId } from '~/lib/skill-starters'

export type SkillsPageData = {
  setup: SkillAiSetup
  catalog: SkillCatalog
  officials: OfficialSkill[]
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
  const db = createDb()
  const [catalog, setup] = await Promise.all([
    skillCatalog(db, { user, agent: null }),
    checkUploadAccess(user).kind === 'allowed'
      ? skillAiSetup(db, user.id)
      : ('done' as const),
  ])
  const { officials, others } = officialSkillsOf(catalog)
  return {
    setup,
    catalog: {
      skills: others,
      chain: markChainOfficial(catalog.chain, officialIdsOf(catalog.skills)),
    },
    officials,
  }
}

export type OfficialSkillPageData = {
  starter: SkillStarterId
  canAdd: boolean
}

export async function loadOfficialSkillPage(
  context: Readonly<RouterContextProvider>,
  starterId: string | undefined,
): Promise<OfficialSkillPageData> {
  const user = await requireSkills(context)
  const starter = starterId ? starterOfId(starterId) : undefined
  if (!starter) throw new Response('Not found', { status: 404 })
  const catalog = await skillCatalog(createDb(), { user, agent: null })
  const official = officialSkillsOf(catalog).officials.find(
    (candidate) => candidate.starter === starter.id,
  )
  if (official?.instance) throw redirect(`/skills/${official.instance.id}`)
  return { starter: starter.id, canAdd: user.selfUploadEnabled === true }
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

export async function loadSkillFilePage(
  context: Readonly<RouterContextProvider>,
  skillId: string | undefined,
  path: string | undefined,
  request: Request,
): Promise<SkillFileView> {
  const version = new URL(request.url).searchParams.get('version')
  const versionNumber = version === null ? null : Number(version)
  if (
    !skillId ||
    !path ||
    (versionNumber !== null && !Number.isSafeInteger(versionNumber)) ||
    (versionNumber !== null && versionNumber < 1)
  )
    throw new Response('Not found', { status: 404 })
  const user = await requireSkills(context)
  const view = await skillFileView(
    createDb(),
    user,
    skillId,
    path,
    versionNumber,
  )
  if (!view) throw new Response('Not found', { status: 404 })
  return view
}

export async function loadSkillsAboutPage(
  context: Readonly<RouterContextProvider>,
): Promise<null> {
  await requireSkills(context)
  return null
}

export async function loadSkillRepositorySuggestions(
  context: Readonly<RouterContextProvider>,
): Promise<SkillRepositorySuggestions> {
  const user = await requireSkills(context)
  if (checkUploadAccess(user).kind !== 'allowed')
    throw new Response('Forbidden', { status: 403 })
  const config = await gitHubAppForWorkspace(user.workspaceId)
  return {
    repositories: config
      ? await workspaceRepositorySuggestions(
          createDb(),
          config,
          user.workspaceId,
        )
      : [],
  }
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
  const db = createDb()
  const preview =
    source.length > SKILL_SOURCE_MAX
      ? ({ kind: 'invalid-source' } as const)
      : await previewSkillSource(db, user.workspaceId, source)
  if (preview.kind !== 'ok')
    return {
      ok: false,
      problem:
        preview.kind === 'invalid-skill'
          ? SKILL_MD_PROBLEMS[preview.reason]
          : preview.kind,
    }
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
