import { parseSubmission, report } from '@conform-to/react/future'
import { useEffect, useEffectEvent, useState } from 'react'
import {
  data,
  redirect,
  useActionData,
  useOutletContext,
  useSearchParams,
} from 'react-router'
import { env } from 'cloudflare:workers'
import { toast } from 'sonner'
import { z } from 'zod'
import { PlusIcon, StackIcon } from '@phosphor-icons/react'
import type { Route } from './+types/projects'
import { HomeListBreadcrumb } from '~/components/app/home-list-breadcrumb'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { validateForm } from '~/lib/forms'
import { getLocale } from '~/lib/i18n.server'
import {
  interruptedReport,
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { projectFormSchema } from '~/lib/project-form'
import { openReplayedProject } from '~/lib/project-replay-notice.server'
import type { SessionUser } from '~/lib/user'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { buildUpgradeRequest } from '~/services/upgrade-request.server'
import {
  listSharedProjects,
  type SharedProjectSummary,
  createProjectContainer,
  joinProject,
  leaveProject,
  listProjectsForIndex,
} from '~/modules/organize'
import { CreateProjectDialog } from '../+components/create-project-dialog'
import type { HomeLayoutContext } from '../+components/home-main'
import { RedesignedProjectsIndex } from '../+components/projects-redesign'
import { AppEmptyState } from '~/components/app/app-empty-state'
import {
  AppPageHeader,
  AppPageHeaderActions,
  AppPageHeaderDescription,
  AppPageHeaderMain,
  AppPageHeaderTitle,
  AppPageHeaderTitleRow,
} from '~/components/app/app-page-header'
import { pageTitleMeta } from '~/lib/page-title'

type LoaderData = {
  sharedProjects: SharedProjectSummary[]
  rows: Awaited<ReturnType<typeof listProjectsForIndex>>
}

export async function loader({
  context,
}: Route.LoaderArgs): Promise<LoaderData> {
  const user = requireUser(context)

  const db = createDb()
  const [sharedProjects, rows] = await Promise.all([
    listSharedProjects(db, user),
    listProjectsForIndex(db, user),
  ])

  return {
    sharedProjects,
    rows,
  }
}

const ProjectMembershipFormSchema = z.object({
  intent: z.enum(['join-project', 'leave-project']),
  projectId: z.string().min(1),
})

export function action(args: Route.ActionArgs) {
  return runConfirmedMutation(() => respond(args))
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (submission, form) =>
    form.get('intent') === 'create-project'
      ? ({
          intent: 'create-project',
          result: interruptedReport(submission, 'project.createInterrupted'),
        } as const)
      : undefined,
  )
}

async function respond({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const form = await request.formData()
  if (form.get('intent') === 'create-project')
    return createProject(request, user, form)
  const submission = validateForm(
    ProjectMembershipFormSchema,
    parseSubmission(form).payload,
  ).value
  if (!submission) throw new Response('Invalid form', { status: 400 })
  const db = createDb()
  const { intent, projectId } = submission
  const result =
    intent === 'join-project'
      ? await joinProject(db, { containerId: projectId, user })
      : await leaveProject(db, { containerId: projectId, user })
  if (result === 'not-found') throw new Response('Not found', { status: 404 })
  return { intent, result } as const
}

async function createProject(
  request: Request,
  user: SessionUser,
  form: FormData,
) {
  const permission = await checkUploadAccess(user)
  if (permission.kind !== 'allowed') {
    return {
      intent: 'create-project',
      errorKey: 'project.errorCreateNotAllowed',
    } as const
  }

  const submission = parseSubmission(form)
  const { error, value } = validateForm(projectFormSchema, submission.payload)
  if (!value)
    return data(
      {
        intent: 'create-project',
        result: report(submission, { error }),
      } as const,
      { status: 400 },
    )

  const db = createDb()
  const result = await createProjectContainer(db, user.workspaceId, user.id, {
    name: value.name,
    description: value.description,
    baseVisibility: value.base_visibility,
    idempotencyKey: value.idempotencyKey,
  })
  if (result.kind === 'project-name-conflict') {
    return data(
      {
        intent: 'create-project',
        result: report<TKey[]>(submission, {
          error: { fieldErrors: { name: ['project.errorNameConflict'] } },
        }),
      } as const,
      { status: 409 },
    )
  }
  if (result.kind === 'project-limit-reached') {
    const upgradeRequest =
      result.billingWorkspaceId && result.observedPlan
        ? await buildUpgradeRequest({
            db,
            actor: {
              id: user.id,
              workspaceId: user.workspaceId,
              kind: user.kind,
            },
            billingWorkspaceId: result.billingWorkspaceId,
            limitType: 'projects',
            observedPlan: result.observedPlan,
            locale: getLocale(request, user.locale),
            appBaseUrl: env.BETTER_AUTH_URL,
          })
        : null
    const refusal = {
      intent: 'create-project',
      errorKey: 'project.errorProjectLimitReached',
      errorVars: { limit: result.limit },
      ...(upgradeRequest ? { upgrade_request: upgradeRequest } : {}),
    } as const
    return upgradeRequest
      ? data(refusal, {
          headers: { 'Cache-Control': 'private, no-store' },
        })
      : refusal
  }
  if (result.kind === 'already-created')
    return await openReplayedProject(result.id)
  return redirect(`/projects/${result.id}`)
}

export default function ProjectsIndex({ loaderData }: Route.ComponentProps) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [createProjectOpen, setCreateProjectOpen] = useState(
    () => searchParams.get('create') === '1',
  )
  const actionData = useActionData<typeof clientAction>()
  const { t } = useT()
  const announceSlackError = useEffectEvent(() => {
    toast.error(t('project.slack.error'))
    setSearchParams(
      (current) => {
        current.delete('slack')
        return current
      },
      { replace: true },
    )
  })
  const slackStatus = searchParams.get('slack')
  useEffect(() => {
    if (slackStatus === 'error') announceSlackError()
  }, [slackStatus])
  const layoutData = useOutletContext<HomeLayoutContext>()
  const workspaceName = layoutData.signedIn ? layoutData.workspaceName : '—'
  const { sharedProjects } = loaderData
  const hasShared = sharedProjects.length > 0

  const handleCreateOpenChange = (open: boolean) => {
    setCreateProjectOpen(open)
    if (!open) {
      setSearchParams(
        (current) => {
          current.delete('create')
          return current
        },
        { replace: true },
      )
    }
  }

  return (
    <>
      <HomeListBreadcrumb title={t('project.projects')} />
      <AppPageHeader as="section">
        <AppPageHeaderMain>
          <AppPageHeaderTitleRow>
            <AppPageHeaderTitle>{t('project.projects')}</AppPageHeaderTitle>
          </AppPageHeaderTitleRow>
          <AppPageHeaderDescription>
            {t('project.workspaceNote', { workspaceName })}
          </AppPageHeaderDescription>
        </AppPageHeaderMain>
        <AppPageHeaderActions>
          <CreateProjectDialog
            open={createProjectOpen}
            onOpenChange={handleCreateOpenChange}
            workspaceName={workspaceName}
            actionResult={
              actionData?.intent === 'create-project' ? actionData : null
            }
          >
            <Button type="button" size="sm">
              <PlusIcon size={14} aria-hidden="true" />
              {t('project.create')}
            </Button>
          </CreateProjectDialog>
        </AppPageHeaderActions>
      </AppPageHeader>
      {loaderData.rows.length === 0 && !hasShared ? (
        <AppEmptyState
          icon={<StackIcon size={16} />}
          title={t('project.emptyTitle')}
          body={t('project.emptyBody')}
        />
      ) : (
        <RedesignedProjectsIndex
          rows={loaderData.rows}
          sharedProjects={sharedProjects}
        />
      )}
    </>
  )
}

export const meta = pageTitleMeta('tb.projects')
