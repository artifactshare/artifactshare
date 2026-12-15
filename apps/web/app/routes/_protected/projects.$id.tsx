import { parseSubmission, report } from '@conform-to/react/future'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type Ref,
  type RefObject,
  type SetStateAction,
} from 'react'
import { cn } from '~/lib/utils'
import {
  data,
  redirect,
  useActionData,
  useFetcher,
  useNavigate,
  useNavigation,
  useSearchParams,
  useViewTransitionState,
} from 'react-router'
import { DotsThreeIcon, PlusIcon, StackIcon } from '@phosphor-icons/react'
import { z } from 'zod'
import type { Route } from './+types/projects.$id'
import { pageTitle } from '~/lib/page-title'
import { ProjectScopeChip } from '~/components/app/visibility-chip'
import { IconButton } from '~/components/app/icon-button'
import {
  ProjectForm,
  type ProjectFormActionResult,
} from '~/components/app/project-form'
import {
  ProjectMembersDialog,
  type ProjectBots,
} from './+components/project-members-dialog'
import {
  countProjectMembers,
  memberCountLabel,
} from './+components/project-member-count'
import { ProjectSlackDialog } from './+components/project-slack-dialog'
import {
  ProjectReplayedNotice,
  useReplayedNotice,
} from './+components/project-replayed-notice'
import { isFlagOn } from '~/lib/feature-flags.server'
import { isHomeWorkspaceAdmin } from '~/modules/access'
import { skillDefaultChain } from '~/services/skill/skill-default-chain.server'
import { projectSkillChoices } from '~/services/skill/skill-defaults.server'
import {
  chainSkillIds,
  markChainOfficial,
  markOfficial,
  officialIdsAmong,
} from '~/services/skill/skill-official.server'
import {
  ProjectDefaultSkillDialog,
  ProjectSkillChain,
  type ProjectDefaultSkill,
} from './+components/project-default-skill'
import { listProjectBots } from '~/modules/membership'
import { readProjectReplayed } from '~/lib/project-replay-notice.server'
import { getContainerSlackChannel } from '~/services/slack/slack-notifications.server'
import {
  ArchiveProjectDialog,
  DeleteProjectDialog,
} from '~/components/app/project-manage-dialogs'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { ProjectPageBreadcrumb } from '~/components/app/project-page-breadcrumb'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { useRelativeTime } from '~/components/app/render-clock'
import { useT } from '~/hooks/use-t'
import { toast } from 'sonner'
import type { TKey, Translator } from '~/lib/i18n'
import { validateForm } from '~/lib/forms'
import {
  interruptedReport,
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { projectFormSchema } from '~/lib/project-form'
import type { EditableVisibility } from '~/lib/shareable-types'
import {
  availableVisibilitiesFor,
  defaultVisibilityFor,
} from '~/lib/shareable-types'
import {
  toUserInfo,
  isOrgWorkspace,
  type SessionUser,
  type UserInfo,
} from '~/lib/user'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { isLinkSharingAllowedByPolicy } from '~/modules/sharing'
import {
  canEditProjectContainer,
  countProjectVisibilityArtifacts,
  findProjectPage,
  findWorkspaceProject,
  type ProjectSummary,
  type SharedProjectSummary,
  canPlaceIntoProject,
  listProjectShareDefaults,
  type ProjectShareDefault,
  updateProjectContainer,
  listProjectPins,
  setProjectPin,
  countProjectParticipants,
  joinProject,
  leaveProject,
  listProjectParticipants,
  touchProjectSeen,
} from '~/modules/organize'
import { toFileRowData, type FileRowData } from '~/lib/file-row-data'
import { FileRow } from '../_home/+components/file-row'
import {
  fileTableColumns,
  fileTableHeadClassName,
  fileTableListClassName,
} from '../_home/+components/file-list-styles'
import { UploadArtifactDialog } from '../_home/+components/upload-artifact-dialog'
import {
  projectContextClassName,
  projectDetailActionsClassName,
} from '~/components/app/project-detail-styles'
import type { AppShellHandle } from './+components/app-shell'
import { listMainClassName } from '~/components/app/page-shell-styles'
import {
  AppPageHeader,
  AppPageHeaderActions,
  AppPageHeaderDescription,
  AppPageHeaderMain,
  AppPageHeaderMeta,
  AppPageHeaderTitle,
  AppPageHeaderTitleRow,
} from '~/components/app/app-page-header'
import { ProjectRedesignBody } from './+components/project-redesign-body'
import {
  ProjectMembershipControls,
  ProjectParticipantsSummary,
} from './+components/project-membership-controls'
import { projectFileRowsQuery } from './+lib/project-subpage.server'
import { getViewerTimezone } from '~/lib/viewer-timezone.server'
import type { ProjectAccess } from '~/modules/access'
import {
  listFeedEvents,
  listProjectViewRanking,
  type FeedEventRow,
} from '~/services/events.server'
const projectDetailTitleClassName =
  'flex items-start gap-[var(--spacing-2)] min-w-0 flex-1'

const projectDetailCopyClassName = 'min-w-0'

const projectMarkClassName =
  'shrink-0 mt-1 text-link max-stack:size-4 max-stack:mt-1.25'

const projectSummaryStripClassName =
  'text-xs flex flex-wrap items-center gap-y-[var(--spacing-2)] gap-x-[var(--spacing-4)] mt-[var(--spacing-2)] p-0 border-0 text-muted-foreground max-stack:gap-[var(--spacing-2)]'

const projectSummaryItemClassName =
  'flex items-center gap-[var(--spacing-2)] min-w-0'

const projectSummaryLabelClassName = 'text-faint font-medium'

const projectAudienceSummaryClassName = 'text-foreground font-medium'

const projectVisibilityClassName = 'text-xs py-1 px-2 leading-tight'

type MemberLoaderData = {
  access: 'member'
  replayed: boolean
  project: ProjectSummary
  user: UserInfo
  workspaceId: string
  workspaceName: string
  workspaceHd: string | null
  defaultVisibility: EditableVisibility
  availableVisibilities: ReadonlyArray<EditableVisibility>
  linkSharingAvailable: boolean
  files: FileRowData[]
  shareDefaults: ProjectShareDefault[]
  slackChannel: Awaited<ReturnType<typeof getContainerSlackChannel>>
  canUpload: boolean
  canEditProject: boolean
  projectBots: ProjectBots | null
  projectArtifactCount: number
  projectActivity: ProjectActivityData
  defaultSkill: ProjectDefaultSkill | null
}

type SharedLoaderData = {
  access: 'shared'
  project: SharedProjectSummary
  user: UserInfo
  workspaceId: string
  workspaceName: string
  slackChannel: { requiresReauthorization: boolean } | null
  files: FileRowData[]
  projectActivity: ProjectActivityData
}

type LoaderData = MemberLoaderData | SharedLoaderData
type ProjectActivityData = {
  pins: Awaited<ReturnType<typeof listProjectPins>>
  feed: FeedEventRow[] | null
  ranking: Awaited<ReturnType<typeof listProjectViewRanking>>
  now: string
  participants: {
    count: number
    top: {
      id: string
      name: string | null
      email: string
      image: string | null
    }[]
  }
  joined: boolean
}

async function loadProjectActivity(
  db: ReturnType<typeof createDb>,
  user: SessionUser,
  project: ProjectAccess,
  timeZone: string,
): Promise<ProjectActivityData> {
  const now = new Date().toISOString()
  const containerId = project.projectId
  const [
    pins,
    feedResult,
    ranking,
    participantCount,
    participantTop,
    joinedRow,
  ] = await Promise.all([
    listProjectPins(db, project, now).catch((error) => {
      logErrorDiagnostic('project.pins-load-failed', error)
      return []
    }),
    listFeedEvents(db, {
      user,
      slice: 'project',
      project,
      timeZone,
      targetRows: 6,
      maxRawEvents: 1000,
    }).catch((error) => {
      logErrorDiagnostic('project.feed-load-failed', error)
      return null
    }),
    listProjectViewRanking(db, { project, now }).catch((error) => {
      logErrorDiagnostic('project.ranking-load-failed', error)
      return []
    }),
    countProjectParticipants(db, containerId).catch(() => 0),
    listProjectParticipants(db, containerId, 4).catch(() => []),
    db
      .selectFrom('project_members')
      .select('user_id')
      .where('container_id', '=', containerId)
      .where('user_id', '=', user.id)
      .executeTakeFirst(),
  ])
  return {
    pins,
    feed: feedResult === null ? null : feedResult.rows,
    ranking,
    now,
    participants: { count: participantCount, top: participantTop },
    joined: Boolean(joinedRow),
  }
}

export const handle: AppShellHandle = {
  searchProject: (loaderData) => {
    const { project } = loaderData as LoaderData
    return { id: project.id, name: project.name }
  },
}

export async function loader(args: Route.LoaderArgs) {
  const projectId = args.params.id
  if (!projectId) throw new Response('Not found', { status: 404 })
  const notice = await readProjectReplayed(args.request, projectId)
  return data(
    await loadProjectPage(args, projectId, notice !== null),
    notice ? { headers: { 'Set-Cookie': notice.clearCookie } } : {},
  )
}

async function loadProjectPage(
  { context, request }: Route.LoaderArgs,
  projectId: string,
  replayed: boolean,
): Promise<LoaderData> {
  const user = requireUser(context)

  const db = createDb()
  const timeZone = getViewerTimezone(request)
  const page = await findProjectPage(db, user, projectId)
  if (!page) throw new Response('Not found', { status: 404 })
  const { access } = page
  if (page.kind === 'shared')
    return loadSharedProject(db, user, page.project, access, timeZone)
  const { project } = page

  const [
    workspace,
    rows,
    canEditProject,
    projectArtifactCount,
    linkSharingAvailable,
    slackChannel,
    canUpload,
  ] = await Promise.all([
    db
      .selectFrom('workspaces')
      .select(['name', 'hd'])
      .where('id', '=', user.workspaceId)
      .executeTakeFirst(),
    projectFileRowsQuery(db, access, user)
      .orderBy('shareables.activity_at', 'desc')
      .execute(),
    canEditProjectContainer(db, user.workspaceId, project.id, user),
    countProjectVisibilityArtifacts(db, project.id),
    isLinkSharingAllowedByPolicy(db, user.workspaceId),
    getContainerSlackChannel(db, project.id),
    canPlaceIntoProject(db, user, project.id),
  ])
  const workspaceHd = workspace?.hd ?? user.hd
  const [shareDefaults, bots, botsEnabled, defaultSkill] = await Promise.all([
    listProjectShareDefaults(db, user.workspaceId, project.id, workspaceHd),
    canEditProject ? listProjectBots(db, user, project.id) : null,
    canEditProject &&
      isFlagOn('bot-members', { workspaceId: user.workspaceId }),
    loadProjectDefaultSkill(db, user, project.id, canEditProject),
  ])

  return {
    access: 'member',
    replayed,
    canUpload,
    project,
    user: toUserInfo(user),
    workspaceId: user.workspaceId,
    workspaceName: workspace?.name ?? workspace?.hd ?? 'Files',
    workspaceHd,
    defaultVisibility: defaultVisibilityFor(isOrgWorkspace(user), 'project'),
    availableVisibilities: availableVisibilitiesFor(
      isOrgWorkspace(user),
      'project',
    ),
    linkSharingAvailable,
    files: rows.map((row) =>
      toFileRowData(row, user.id, {
        externalContext: {
          workspaceHd,
          selfEmail: project.createdByEmail,
        },
      }),
    ),
    shareDefaults,
    slackChannel,
    canEditProject,
    projectBots:
      bots && !project.archivedAt && (botsEnabled || bots.length > 0)
        ? { list: bots, canCreate: botsEnabled }
        : null,
    projectArtifactCount,
    projectActivity: await loadProjectActivity(db, user, access, timeZone),
    defaultSkill,
  }
}

async function loadProjectDefaultSkill(
  db: ReturnType<typeof createDb>,
  user: SessionUser,
  projectId: string,
  canEditProject: boolean,
): Promise<ProjectDefaultSkill | null> {
  if (!(await isFlagOn('skills', { workspaceId: user.workspaceId })))
    return null
  const viewer = { user, agent: null }
  const [chain, choices, canChangeWorkspace] = await Promise.all([
    skillDefaultChain(db, viewer, projectId),
    canEditProject ? projectSkillChoices(db, user, projectId) : null,
    isHomeWorkspaceAdmin(db, user, user.workspaceId),
  ])
  if (!chain) return null
  const officials = await officialIdsAmong(db, viewer, [
    ...chainSkillIds(chain),
    ...(choices ?? []).map((choice) => choice.id),
  ])
  return {
    chain: markChainOfficial(chain, officials),
    choices: choices?.map((choice) => markOfficial(choice, officials)) ?? null,
    canChangeWorkspace,
  }
}

async function loadSharedProject(
  db: ReturnType<typeof createDb>,
  user: SessionUser,
  project: SharedProjectSummary,
  access: ProjectAccess,
  timeZone: string,
): Promise<SharedLoaderData> {
  const [workspace, rows, slackChannel] = await Promise.all([
    db
      .selectFrom('workspaces')
      .select(['name', 'hd'])
      .where('id', '=', user.workspaceId)
      .executeTakeFirst(),
    projectFileRowsQuery(db, access, user)
      .orderBy('shareables.activity_at', 'desc')
      .execute(),
    getContainerSlackChannel(db, project.id),
  ])

  return {
    access: 'shared',
    project,
    user: toUserInfo(user),
    workspaceId: user.workspaceId,
    workspaceName: workspace?.name ?? workspace?.hd ?? 'Files',
    slackChannel: slackChannel
      ? { requiresReauthorization: slackChannel.requiresReauthorization }
      : null,
    files: rows.map((row) =>
      toFileRowData(row, user.id, {
        externalContext: {
          workspaceHd: project.sourceWorkspaceHd,
          selfEmail: project.createdByEmail,
        },
      }),
    ),
    projectActivity: await loadProjectActivity(db, user, access, timeZone),
  }
}

const ProjectDetailFormSchema = z.discriminatedUnion('intent', [
  z.object({ intent: z.literal('seen') }),
  z.object({ intent: z.literal('join-project') }),
  z.object({ intent: z.literal('leave-project') }),
  z.object({ intent: z.literal('pin'), shareableId: z.string().min(1) }),
  z.object({ intent: z.literal('unpin'), shareableId: z.string().min(1) }),
])

export function action(args: Route.ActionArgs) {
  return runConfirmedMutation(() => respond(args))
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (submission, form) =>
    form.get('intent') === 'update-project'
      ? ({
          intent: 'update-project',
          result: interruptedReport(
            submission,
            'settings.submissionInterrupted',
          ),
        } as const)
      : undefined,
  )
}

async function respond({ request, params, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const projectId = params.id
  if (!projectId) throw new Response('Not found', { status: 404 })

  const form = await request.formData()
  if (form.get('intent') === 'update-project')
    return updateProject(user, projectId, form)
  const submission = validateForm(
    ProjectDetailFormSchema,
    parseSubmission(form).payload,
  ).value
  if (!submission) throw new Response('Invalid form', { status: 400 })
  if (submission.intent === 'seen') {
    await touchProjectSeen(createDb(), {
      containerId: projectId,
      userId: user.id,
    })
    return { intent: submission.intent, ok: true } as const
  }
  if (
    submission.intent === 'join-project' ||
    submission.intent === 'leave-project'
  ) {
    const db = createDb()
    const result =
      submission.intent === 'join-project'
        ? await joinProject(db, { containerId: projectId, user })
        : await leaveProject(db, { containerId: projectId, user })
    if (result === 'not-found') throw new Response('Not found', { status: 404 })
    return { intent: submission.intent, result } as const
  }
  const result = await setProjectPin(createDb(), user, {
    projectId,
    shareableId: submission.shareableId,
    pinned: submission.intent === 'pin',
  })
  if (result === 'not-found') throw new Response('Not found', { status: 404 })
  if (result === 'forbidden') throw new Response('Forbidden', { status: 403 })
  if (result === 'limit-reached')
    throw new Response('Pin limit reached', { status: 400 })
  return { intent: submission.intent, ok: true } as const
}

async function updateProject(
  user: SessionUser,
  projectId: string,
  form: FormData,
) {
  const db = createDb()
  const project = await findWorkspaceProject(
    db,
    user.workspaceId,
    projectId,
    user,
  )
  if (!project) throw new Response('Not found', { status: 404 })
  const canEditProject = await canEditProjectContainer(
    db,
    user.workspaceId,
    projectId,
    user,
  )
  if (!canEditProject) {
    return {
      intent: 'update-project',
      errorKey: 'project.errorEditForbidden',
    } as const
  }

  const submission = parseSubmission(form)
  const { error, value } = validateForm(projectFormSchema, submission.payload)
  if (!value)
    return data(
      {
        intent: 'update-project',
        result: report(submission, { error }),
      } as const,
      { status: 400 },
    )
  const updated = await updateProjectContainer(
    db,
    user.workspaceId,
    projectId,
    {
      name: value.name,
      description: value.description,
      baseVisibility: value.base_visibility,
      ...(value.base_visibility === 'workspace'
        ? { workspaceDefaultRole: value.workspace_default_role }
        : {}),
    },
  )
  if (updated.kind === 'not-found') {
    throw new Response('Not found', { status: 404 })
  }
  if (updated.kind === 'project-name-conflict') {
    return data(
      {
        intent: 'update-project',
        result: report<TKey[]>(submission, {
          error: { fieldErrors: { name: ['project.errorNameConflict'] } },
        }),
      } as const,
      { status: 409 },
    )
  }
  return redirect(`/projects/${updated.project.id}`)
}

export default function ProjectDetail({
  loaderData,
}: Pick<Route.ComponentProps, 'loaderData'>) {
  const [searchParams, setSearchParams] = useSearchParams()
  const { t } = useT()
  const seenFetcher = useFetcher()
  const { submit: submitSeen } = seenFetcher
  const projectId = loaderData.project.id
  const announceSlackResult = useEffectEvent((status: string) => {
    if (status === 'connected') {
      toast(
        t('project.slack.toast', {
          channel: searchParams.get('channel') ?? '',
        }),
      )
    } else {
      toast.error(t('project.slack.error'))
    }
    setSearchParams(
      (current) => {
        current.delete('slack')
        current.delete('channel')
        return current
      },
      { replace: true },
    )
  })
  const slackStatus = searchParams.get('slack')
  useEffect(() => {
    if (slackStatus === 'connected' || slackStatus === 'error')
      announceSlackResult(slackStatus)
  }, [slackStatus])
  // projectId intentionally retriggers the client-only clear on in-place navigation;
  // doing this in the loader would also clear unread state during prefetch.
  useEffect(() => {
    submitSeen({ intent: 'seen' }, { method: 'post' })
  }, [submitSeen, projectId])
  if (loaderData.access === 'shared') {
    return <SharedProjectDetail loaderData={loaderData} />
  }
  return <MemberProjectDetail loaderData={loaderData} />
}

type DialogKind =
  | 'upload'
  | 'edit'
  | 'shareDefaults'
  | 'archive'
  | 'delete'
  | 'slack'
  | 'defaultSkill'

function MemberProjectDetail({ loaderData }: { loaderData: MemberLoaderData }) {
  const formatRelative = useRelativeTime()
  const leaveFetcher = useFetcher()
  const [openDialog, setOpenDialog] = useState<DialogKind | null>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const edit = useCloseEditAfterSave(setOpenDialog)
  const navigate = useNavigate()
  const translator = useT()
  const { t, locale } = translator
  const { project, files } = loaderData
  const replayed = useReplayedNotice(project.id, loaderData.replayed)
  const shareDefaults = loaderData.shareDefaults
  const showShareDefaultsAction =
    shareDefaults.length > 0 || loaderData.canEditProject
  const shareDefaultsActionLabel = projectShareDefaultsLabel(
    shareDefaults,
    translator,
  )
  const title = project.name
  const isTransitioning = useViewTransitionState(`/projects/${project.id}`)
  const fileUpdatedAt = files[0]?.modifiedTime ?? null
  const fileUpdated = useMemo(
    () => (fileUpdatedAt ? formatRelative(fileUpdatedAt, locale) : null),
    [fileUpdatedAt, locale, formatRelative],
  )
  const uploadDestination = useMemo(
    () => ({
      containerId: project.id,
      label: project.name,
      baseVisibility: project.baseVisibility,
      hasSlackChannel: Boolean(loaderData.slackChannel),
      slackChannelName:
        loaderData.slackChannel?.channelName.replace(/^#/, '') ?? null,
      slackRequiresReauthorization:
        loaderData.slackChannel?.requiresReauthorization ?? false,
      shareDefaults,
    }),
    [
      project.id,
      project.name,
      project.baseVisibility,
      shareDefaults,
      loaderData.slackChannel,
    ],
  )
  return (
    <>
      <main className={listMainClassName}>
        <ProjectPageBreadcrumb title={title} />
        <section
          className={projectContextClassName}
          style={{
            viewTransitionName: isTransitioning
              ? `project-${project.id}-surface`
              : 'none',
          }}
        >
          {
            <AppPageHeader>
              <AppPageHeaderMain>
                <AppPageHeaderTitleRow>
                  <StackIcon
                    className={projectMarkClassName}
                    size={16}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <AppPageHeaderTitle className="max-stack:pr-9">
                      {title}
                    </AppPageHeaderTitle>
                    {project.description ? (
                      <AppPageHeaderDescription>
                        {project.description}
                      </AppPageHeaderDescription>
                    ) : loaderData.canEditProject ? (
                      <AppPageHeaderMeta>
                        <Button
                          type="button"
                          variant="link"
                          className="h-auto p-0 text-left text-sm"
                          data-opens="project-description"
                          onClick={() => setOpenDialog('edit')}
                        >
                          {t('project.addDescription')}
                        </Button>
                      </AppPageHeaderMeta>
                    ) : null}
                  </div>
                </AppPageHeaderTitleRow>
              </AppPageHeaderMain>
              <AppPageHeaderActions>
                <MemberDetailActions
                  bare
                  loaderData={loaderData}
                  leaveFetcher={leaveFetcher}
                  menuButtonRef={menuButtonRef}
                  setOpenDialog={setOpenDialog}
                  shareDefaultsActionLabel={shareDefaultsActionLabel}
                  showShareDefaultsAction={showShareDefaultsAction}
                />
              </AppPageHeaderActions>
            </AppPageHeader>
          }
          <MemberSummaryStrip
            baseVisibility={project.baseVisibility}
            fileCount={files.length}
            fileUpdated={fileUpdated}
            createdAt={project.createdAt}
            defaultSkill={loaderData.defaultSkill}
            onDefaultSkillChange={() => setOpenDialog('defaultSkill')}
          />
        </section>
        {replayed ? <ProjectReplayedNotice name={project.name} /> : null}
        {loaderData.slackChannel?.requiresReauthorization &&
        !project.archivedAt ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{t('project.slack.reauthorizationWarning')}</span>
              {loaderData.canEditProject ||
              loaderData.projectActivity.joined ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setOpenDialog('slack')}
                >
                  {t('project.slack.reauthorize')}
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        <ProjectRedesignBody
          projectId={project.id}
          files={files}
          pins={loaderData.projectActivity.pins}
          feed={loaderData.projectActivity.feed}
          ranking={loaderData.projectActivity.ranking}
          now={loaderData.projectActivity.now}
          canPin
          canUpload={loaderData.canUpload}
          archived={Boolean(project.archivedAt)}
          onUpload={() => setOpenDialog('upload')}
        />
      </main>
      {loaderData.canUpload ? (
        <UploadArtifactDialog
          open={openDialog === 'upload'}
          onOpenChange={(v) => setOpenDialog(v ? 'upload' : null)}
          defaultVisibility={loaderData.defaultVisibility}
          workspaceHd={loaderData.workspaceHd}
          availableVisibilities={loaderData.availableVisibilities}
          linkSharingAvailable={loaderData.linkSharingAvailable}
          user={loaderData.user}
          destination={uploadDestination}
        />
      ) : null}
      <EditProjectDialog
        open={openDialog === 'edit'}
        onOpenChange={(open) => setOpenDialog(open ? 'edit' : null)}
        saving={edit.saving}
        actionResult={edit.actionResult}
        menuButtonRef={menuButtonRef}
        project={project}
        workspaceName={loaderData.workspaceName}
      />
      <ProjectMembersDialog
        open={openDialog === 'shareDefaults'}
        onOpenChange={(v) => setOpenDialog(v ? 'shareDefaults' : null)}
        projectId={project.id}
        projectName={project.name}
        canEdit={loaderData.canEditProject}
        viewerEmail={loaderData.user.email}
        workspaceHd={loaderData.workspaceHd}
        defaults={shareDefaults}
        artifactCount={loaderData.projectArtifactCount}
        currentUser={loaderData.user}
        bots={loaderData.projectBots}
      />
      <ArchiveProjectDialog
        open={openDialog === 'archive'}
        onOpenChange={(v) => setOpenDialog(v ? 'archive' : null)}
        projectId={project.id}
        projectName={project.name}
        onSuccess={() => navigate('/projects')}
      />
      <DeleteProjectDialog
        open={openDialog === 'delete'}
        onOpenChange={(v) => setOpenDialog(v ? 'delete' : null)}
        projectId={project.id}
        projectName={project.name}
        isEmpty={files.length === 0}
        onSuccess={() => navigate('/projects')}
      />
      <ProjectSlackDialog
        open={openDialog === 'slack'}
        onOpenChange={(open) => setOpenDialog(open ? 'slack' : null)}
        projectId={project.id}
      />
      {loaderData.defaultSkill?.choices ? (
        <ProjectDefaultSkillDialog
          open={openDialog === 'defaultSkill'}
          onOpenChange={(open) => setOpenDialog(open ? 'defaultSkill' : null)}
          projectId={project.id}
          current={loaderData.defaultSkill.chain.project}
          choices={loaderData.defaultSkill.choices}
        />
      ) : null}
    </>
  )
}

function useCloseEditAfterSave(
  setOpenDialog: Dispatch<SetStateAction<DialogKind | null>>,
) {
  const actionData = useActionData<typeof clientAction>()
  const navigation = useNavigation()
  const saving =
    navigation.state !== 'idle' &&
    navigation.formData?.get('intent') === 'update-project'
  const actionResult =
    actionData?.intent === 'update-project' ? actionData : null
  const [wasSaving, setWasSaving] = useState(saving)
  if (saving !== wasSaving) {
    setWasSaving(saving)
    if (!saving && !actionResult)
      setOpenDialog((current) => (current === 'edit' ? null : current))
  }
  return { saving, actionResult }
}

export function MemberDetailActions({
  bare = false,
  loaderData,
  leaveFetcher,
  menuButtonRef,
  setOpenDialog,
  shareDefaultsActionLabel,
  showShareDefaultsAction,
}: {
  bare?: boolean
  loaderData: MemberLoaderData
  leaveFetcher: ReturnType<typeof useFetcher>
  menuButtonRef?: Ref<HTMLButtonElement>
  setOpenDialog: (dialog: DialogKind | null) => void
  shareDefaultsActionLabel: string
  showShareDefaultsAction: boolean
}) {
  const { t } = useT()
  const actions = (
    <>
      <>
        <ProjectParticipantsSummary
          participants={loaderData.projectActivity.participants}
        />
        {!loaderData.projectActivity.joined || !loaderData.canEditProject ? (
          <ProjectMembershipControls
            joined={loaderData.projectActivity.joined}
          />
        ) : null}
      </>
      {showShareDefaultsAction ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setOpenDialog('shareDefaults')}
        >
          {shareDefaultsActionLabel}
        </Button>
      ) : null}
      {loaderData.canUpload ? (
        <Button
          type="button"
          variant="default"
          size="sm"
          onClick={() => setOpenDialog('upload')}
        >
          <PlusIcon size={14} aria-hidden="true" />
          {t('tb.addFile')}
        </Button>
      ) : null}
      <MemberProjectMenu
        loaderData={loaderData}
        leaveFetcher={leaveFetcher}
        menuButtonRef={menuButtonRef}
        setOpenDialog={setOpenDialog}
      />
    </>
  )

  return bare ? (
    actions
  ) : (
    <div className={projectDetailActionsClassName}>{actions}</div>
  )
}

function MemberSummaryStrip({
  baseVisibility,
  fileCount,
  fileUpdated,
  createdAt,
  defaultSkill,
  onDefaultSkillChange,
}: {
  baseVisibility: ProjectSummary['baseVisibility']
  fileCount: number
  fileUpdated: string | null
  createdAt: string
  defaultSkill: ProjectDefaultSkill | null
  onDefaultSkillChange: () => void
}) {
  const formatRelative = useRelativeTime()
  const { tPlural, t, locale } = useT()
  return (
    <div className={projectSummaryStripClassName}>
      <>
        <span className={projectSummaryItemClassName}>
          <ProjectScopeChip
            baseVisibility={baseVisibility}
            className={projectVisibilityClassName}
          />
        </span>
        <span className={projectSummaryItemClassName}>
          {tPlural('project.fileCount', fileCount)}
          {' · '}
          {fileUpdated
            ? t('project.fileUpdated', { time: fileUpdated })
            : t('project.created', {
                time: formatRelative(createdAt, locale),
              })}
        </span>
        {defaultSkill ? (
          <span className={projectSummaryItemClassName}>
            <span className={projectSummaryLabelClassName}>
              {t('project.defaultSkill.label')}
            </span>
            <ProjectSkillChain
              skill={defaultSkill}
              onChangeProject={onDefaultSkillChange}
            />
          </span>
        ) : null}
      </>
    </div>
  )
}

function ProjectFileTable({ files }: { files: FileRowData[] }) {
  const { t } = useT()
  return (
    <div className={fileTableListClassName}>
      <div
        className={cn(fileTableHeadClassName, fileTableColumns)}
        aria-hidden="true"
      >
        <span>{t('table.name')}</span>
        <span>{t('table.visibility')}</span>
        <span>{t('table.modified')}</span>
        <span>{t('table.activity')}</span>
        <span>{t('table.owner')}</span>
        <span />
      </div>
      {files.map((file) => (
        <FileRow key={file.id} data={file} />
      ))}
    </div>
  )
}

function SharedProjectDetail({ loaderData }: { loaderData: SharedLoaderData }) {
  const formatRelative = useRelativeTime()
  const { tPlural, t, locale } = useT()
  const { project, files } = loaderData
  const title = project.name
  const fileUpdatedAt = files[0]?.modifiedTime ?? null
  const fileUpdated = useMemo(
    () => (fileUpdatedAt ? formatRelative(fileUpdatedAt, locale) : null),
    [fileUpdatedAt, locale, formatRelative],
  )
  return (
    <main className={listMainClassName}>
      <ProjectPageBreadcrumb title={title} />
      <section className={projectContextClassName}>
        <AppPageHeader>
          <AppPageHeaderMain>
            <AppPageHeaderTitleRow>
              <StackIcon
                className={projectMarkClassName}
                size={16}
                aria-hidden="true"
              />
              <div className="min-w-0">
                <AppPageHeaderTitle>{title}</AppPageHeaderTitle>
                {project.description ? (
                  <AppPageHeaderDescription>
                    {project.description}
                  </AppPageHeaderDescription>
                ) : null}
              </div>
            </AppPageHeaderTitleRow>
          </AppPageHeaderMain>
          <AppPageHeaderActions>
            <ProjectParticipantsSummary
              participants={loaderData.projectActivity.participants}
            />
            <ProjectMembershipControls
              joined={loaderData.projectActivity.joined}
            />
            <span className="text-muted-foreground inline-flex items-center rounded-md border px-2 py-0.5 text-xs">
              {t('project.sharedReadOnly')}
            </span>
          </AppPageHeaderActions>
        </AppPageHeader>
        <div className={projectSummaryStripClassName}>
          <span className={projectSummaryItemClassName}>
            <strong className={projectSummaryLabelClassName}>
              {t('project.sharedLabel')}
            </strong>
            <span className={projectAudienceSummaryClassName}>
              {project.sourceWorkspaceName}
            </span>
          </span>
          <span className={projectSummaryItemClassName}>
            {tPlural('project.fileCount', files.length)}
            {' · '}
            {fileUpdated
              ? t('project.fileUpdated', { time: fileUpdated })
              : t('project.created', {
                  time: formatRelative(project.createdAt, locale),
                })}
          </span>
        </div>
      </section>
      {loaderData.slackChannel?.requiresReauthorization ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t('project.slack.reauthorizationWarning')}
          </AlertDescription>
        </Alert>
      ) : null}
      <ProjectRedesignBody
        projectId={project.id}
        files={files}
        pins={loaderData.projectActivity.pins}
        feed={loaderData.projectActivity.feed}
        ranking={loaderData.projectActivity.ranking}
        now={loaderData.projectActivity.now}
        canPin={false}
        canUpload={false}
        archived={false}
        onUpload={() => {}}
      />
    </main>
  )
}

function EditProjectDialog({
  open,
  onOpenChange,
  saving,
  actionResult,
  menuButtonRef,
  project,
  workspaceName,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  saving: boolean
  actionResult: ProjectFormActionResult | null
  menuButtonRef: RefObject<HTMLButtonElement | null>
  project: ProjectSummary
  workspaceName: string
}) {
  const { t } = useT()
  const openerRef = useRef<Element | null>(null)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !saving) onOpenChange(next)
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        closeDisabled={saving}
        onOpenAutoFocus={(event) => {
          const opener = document.activeElement
          openerRef.current = opener
          const description =
            opener instanceof HTMLElement &&
            opener.dataset.opens === 'project-description'
              ? event.currentTarget instanceof HTMLElement
                ? event.currentTarget.querySelector('textarea')
                : null
              : null
          if (description) {
            event.preventDefault()
            description.focus()
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const opener = openerRef.current
          const target =
            opener instanceof HTMLElement && opener.isConnected
              ? opener
              : menuButtonRef.current
          target?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('project.editTitle')}</DialogTitle>
          <DialogDescription>
            {t('project.editDescription', { workspaceName })}
          </DialogDescription>
        </DialogHeader>
        <ProjectForm
          project={project}
          actionResult={actionResult}
          saving={saving}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function MemberProjectMenu({
  loaderData,
  leaveFetcher,
  menuButtonRef,
  setOpenDialog,
}: {
  loaderData: MemberLoaderData
  leaveFetcher: ReturnType<typeof useFetcher>
  menuButtonRef?: Ref<HTMLButtonElement>
  setOpenDialog: (dialog: DialogKind | null) => void
}) {
  const { t } = useT()
  return loaderData.canEditProject || loaderData.projectActivity.joined ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          ref={menuButtonRef}
          type="button"
          icon={DotsThreeIcon}
          size="md"
          className="max-stack:absolute max-stack:top-2.5 max-stack:right-2.5"
          aria-label={t('project.menu')}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {!loaderData.project.archivedAt ? (
          <DropdownMenuItem onSelect={() => setOpenDialog('slack')}>
            {t('project.slack.title')}
          </DropdownMenuItem>
        ) : null}
        {loaderData.canEditProject ? (
          <DropdownMenuItem onSelect={() => setOpenDialog('edit')}>
            {t('project.edit')}
          </DropdownMenuItem>
        ) : null}
        {loaderData.defaultSkill?.choices ? (
          <DropdownMenuItem onSelect={() => setOpenDialog('defaultSkill')}>
            {t('project.defaultSkill.label')}
          </DropdownMenuItem>
        ) : null}
        {loaderData.projectActivity.joined ? (
          <DropdownMenuItem
            onSelect={() =>
              leaveFetcher.submit(
                { intent: 'leave-project' },
                { method: 'post' },
              )
            }
          >
            {t('project.leave')}
          </DropdownMenuItem>
        ) : null}
        {loaderData.canEditProject ? (
          <DropdownMenuItem onSelect={() => setOpenDialog('archive')}>
            {t('project.archive')}
          </DropdownMenuItem>
        ) : null}
        {loaderData.canEditProject ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => setOpenDialog('delete')}
            >
              {t('project.delete')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null
}

function projectShareDefaultsLabel(
  shareDefaults: MemberLoaderData['shareDefaults'],
  translator: Translator,
) {
  const counts = countProjectMembers(shareDefaults)
  if (counts.people === 0 && counts.bots === 0)
    return translator.t('projectShareDefaults.actionEmpty')
  return memberCountLabel(
    translator,
    'projectShareDefaults.actionWithCount',
    counts,
  )
}

export function meta({ loaderData }: Route.MetaArgs) {
  const name = loaderData?.project.name
  return name ? pageTitle(name) : []
}
