import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { cn } from '~/lib/utils'
import {
  Form,
  redirect,
  useActionData,
  useFetcher,
  useNavigate,
  useNavigation,
  useSearchParams,
  useViewTransitionState,
} from 'react-router'
import { IconDots, IconPlus, IconStack2 as Layers } from '@tabler/icons-react'
import { z } from 'zod'
import type { Route } from './+types/projects.$id'
import { ProjectScopeChip } from '~/components/app/visibility-chip'
import { IconButton } from '~/components/app/icon-button'
import { ProjectScopeField } from '~/components/app/project-scope-field'
import { ProjectAudienceDialog } from '~/components/app/project-audience-dialog'
import { ProjectSlackDialog } from './+components/project-slack-dialog'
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { Textarea } from '~/components/ui/textarea'
import { useRelativeTime } from '~/components/app/render-clock'
import { useT } from '~/hooks/use-t'
import { toast } from 'sonner'
import type { TKey } from '~/lib/i18n'
import type { EditableVisibility } from '~/lib/shareable-types'
import {
  availableVisibilitiesFor,
  defaultVisibilityFor,
} from '~/lib/shareable-types'
import { isExternalPostingEnabledForWorkspace } from '~/services/project/project-external-posting.server'
import {
  toUserInfo,
  isOrgWorkspace,
  type SessionUser,
  type UserInfo,
} from '~/lib/user'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { isLinkSharingAllowedByPolicy } from '~/services/link/link-sharing.server'
import { parseFormBody } from '~/lib/form'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import {
  canEditProjectContainer,
  countProjectVisibilityArtifacts,
  findProjectPage,
  findWorkspaceProject,
  getProjectShareRoleForEmail,
  normalizeProjectDescription,
  normalizeProjectName,
  parseProjectBaseVisibility,
  type ProjectSummary,
  type SharedProjectSummary,
} from '~/services/project/projects.server'
import { canPlaceIntoProject } from '~/services/project/project-placement.server'
import {
  listProjectShareDefaults,
  type ProjectShareDefault,
} from '~/services/project/project-share-defaults.server'
import { updateProjectContainer } from '~/services/project/project-lifecycle.server'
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
  listProjectPins,
  setProjectPin,
} from '~/services/project/project-pins.server'
import {
  countProjectParticipants,
  joinProject,
  leaveProject,
  listProjectParticipants,
  touchProjectSeen,
} from '~/services/project/project-membership.server'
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
  externalPostingEnabled: boolean
  projectArtifactCount: number
  projectActivity: ProjectActivityData
}

type SharedLoaderData = {
  access: 'shared'
  project: SharedProjectSummary
  user: UserInfo
  workspaceId: string
  workspaceName: string
  canPost: boolean
  canManage: boolean
  projectWorkspaceHd: string | null
  audienceCount: number
  externalAudienceCount: number
  shareDefaults: ProjectShareDefault[]
  slackChannel: { requiresReauthorization: boolean } | null
  projectArtifactCount: number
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
  searchProject: (data) => {
    const { project } = data as LoaderData
    return { id: project.id, name: project.name }
  },
}

export async function loader({
  params,
  context,
  request,
}: Route.LoaderArgs): Promise<LoaderData> {
  const user = requireUser(context)
  const projectId = params.id
  if (!projectId) throw new Response('Not found', { status: 404 })

  const db = createDb()
  const timeZone = getViewerTimezone(request)
  const page = await findProjectPage(db, user, projectId)
  if (!page) throw new Response('Not found', { status: 404 })
  const { access } = page
  if (page.kind === 'shared')
    return loadSharedProject(db, user, page.project, access, timeZone)
  const { project } = page

  const managerRoleEnabled = await isExternalPostingEnabledForWorkspace(
    db,
    user.workspaceId,
  )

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
    canEditProjectContainer(db, user.workspaceId, project.id, user, {
      managerRoleEnabled,
    }),
    countProjectVisibilityArtifacts(db, project.id),
    isLinkSharingAllowedByPolicy(db, user.workspaceId),
    getContainerSlackChannel(db, project.id),
    canPlaceIntoProject(db, user, project.id),
  ])
  const workspaceHd = workspace?.hd ?? user.hd
  const shareDefaults = await listProjectShareDefaults(
    db,
    user.workspaceId,
    project.id,
    workspaceHd,
  )

  return {
    access: 'member',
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
    externalPostingEnabled: managerRoleEnabled,
    projectArtifactCount,
    projectActivity: await loadProjectActivity(db, user, access, timeZone),
  }
}

async function loadSharedProject(
  db: ReturnType<typeof createDb>,
  user: SessionUser,
  project: SharedProjectSummary,
  access: ProjectAccess,
  timeZone: string,
): Promise<SharedLoaderData> {
  const [workspace, rows, externalPostingEnabled, slackChannel] =
    await Promise.all([
      db
        .selectFrom('workspaces')
        .select(['name', 'hd'])
        .where('id', '=', user.workspaceId)
        .executeTakeFirst(),
      projectFileRowsQuery(db, access, user)
        .orderBy('shareables.activity_at', 'desc')
        .execute(),
      isExternalPostingEnabledForWorkspace(db, project.workspaceId),
      getContainerSlackChannel(db, project.id),
    ])

  const role = externalPostingEnabled
    ? await getProjectShareRoleForEmail(db, project.id, user.email)
    : null
  const canPost = await canPlaceIntoProject(db, user, project.id)
  const canManage = role === 'manager'
  const defaults =
    canPost || canManage
      ? await listProjectShareDefaults(
          db,
          project.workspaceId,
          project.id,
          project.sourceWorkspaceHd,
        )
      : []
  const viewerEmail = normalizeGrantEmail(user.email)
  const audienceOthers = defaults.filter((d) => d.email !== viewerEmail)
  const audienceCount = audienceOthers.length
  const externalAudienceCount = audienceOthers.filter(
    (d) => d.isExternal,
  ).length
  const projectArtifactCount = canManage
    ? await countProjectVisibilityArtifacts(db, project.id)
    : 0

  return {
    access: 'shared',
    project,
    user: toUserInfo(user),
    workspaceId: user.workspaceId,
    workspaceName: workspace?.name ?? workspace?.hd ?? 'Files',
    canPost,
    canManage,
    projectWorkspaceHd: project.sourceWorkspaceHd,
    audienceCount,
    externalAudienceCount,
    shareDefaults: canManage ? defaults : [],
    slackChannel: slackChannel
      ? { requiresReauthorization: slackChannel.requiresReauthorization }
      : null,
    projectArtifactCount,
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
  z.object({
    intent: z.literal('update-project'),
    name: z.string().optional(),
    description: z.string().optional(),
    base_visibility: z.string().optional(),
  }),
])

export async function action({ request, params, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const projectId = params.id
  if (!projectId) throw new Response('Not found', { status: 404 })

  const submission = await parseFormBody(request, ProjectDetailFormSchema)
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
  if (submission.intent === 'pin' || submission.intent === 'unpin') {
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

  const db = createDb()
  const project = await findWorkspaceProject(
    db,
    user.workspaceId,
    projectId,
    user,
  )
  if (!project) throw new Response('Not found', { status: 404 })
  const managerRoleEnabled = await isExternalPostingEnabledForWorkspace(
    db,
    user.workspaceId,
  )
  const canEditProject = await canEditProjectContainer(
    db,
    user.workspaceId,
    projectId,
    user,
    { managerRoleEnabled },
  )
  if (!canEditProject) {
    return {
      intent: submission.intent,
      errorKey: 'project.errorEditForbidden',
    } as const
  }

  const name = normalizeProjectName(submission.name)
  if (!name) {
    return {
      intent: 'update-project',
      errorKey: 'project.errorNameRequired',
    } as const
  }
  const description = normalizeProjectDescription(submission.description)
  const baseVisibility = parseProjectBaseVisibility(submission.base_visibility)
  const updated = await updateProjectContainer(
    db,
    user.workspaceId,
    projectId,
    {
      name,
      description,
      baseVisibility,
    },
  )
  if (updated.kind === 'not-found') {
    throw new Response('Not found', { status: 404 })
  }
  if (updated.kind === 'project-name-conflict') {
    return {
      intent: 'update-project',
      errorKey: 'project.errorNameConflict',
    } as const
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

function MemberProjectDetail({ loaderData }: { loaderData: MemberLoaderData }) {
  const formatRelative = useRelativeTime()
  const leaveFetcher = useFetcher()
  const [openDialog, setOpenDialog] = useState<DialogKind | null>(null)
  const [editErrorVisible, setEditErrorVisible] = useState(true)
  const submittedEditRef = useRef(false)
  const actionData = useActionData<typeof action>()
  const navigate = useNavigate()
  const navigation = useNavigation()
  const { t, locale } = useT()
  const { project, files } = loaderData
  const shareDefaults = loaderData.shareDefaults
  const audienceSummary = memberProjectAudienceSummary(
    project,
    shareDefaults,
    t,
  )
  const showShareDefaultsAction =
    shareDefaults.length > 0 || loaderData.canEditProject
  const shareDefaultsActionLabel = projectShareDefaultsLabel(
    shareDefaults.length,
    t,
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
  const editErrorKey =
    actionData?.intent === 'update-project' ? actionData.errorKey : null

  useEffect(() => {
    const submittingEdit =
      navigation.state !== 'idle' &&
      navigation.formData?.get('intent') === 'update-project'
    if (submittingEdit) {
      submittedEditRef.current = true
      setEditErrorVisible(true)
      return
    }
    if (!submittedEditRef.current || navigation.state !== 'idle') return
    submittedEditRef.current = false
    if (editErrorKey) return
    setOpenDialog((current) => (current === 'edit' ? null : current))
  }, [editErrorKey, navigation.formData, navigation.state])

  const handleEditOpenChange = (open: boolean) => {
    setOpenDialog(open ? 'edit' : null)
    if (!open) setEditErrorVisible(false)
  }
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
                  <Layers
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
                  setOpenDialog={setOpenDialog}
                  shareDefaultsActionLabel={shareDefaultsActionLabel}
                  showShareDefaultsAction={showShareDefaultsAction}
                />
              </AppPageHeaderActions>
            </AppPageHeader>
          }
          <MemberSummaryStrip
            baseVisibility={project.baseVisibility}
            audienceSummary={audienceSummary}
            fileCount={files.length}
            fileUpdated={fileUpdated}
            createdAt={project.createdAt}
          />
        </section>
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
          homeOwnerName={loaderData.user.name ?? loaderData.user.email}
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
        onOpenChange={handleEditOpenChange}
        project={project}
        workspaceName={loaderData.workspaceName}
        errorKey={editErrorVisible ? editErrorKey : null}
      />
      <ProjectAudienceDialog
        open={openDialog === 'shareDefaults'}
        onOpenChange={(v) => setOpenDialog(v ? 'shareDefaults' : null)}
        projectId={project.id}
        canEdit={loaderData.canEditProject}
        externalPostingEnabled={loaderData.externalPostingEnabled}
        viewerEmail={loaderData.user.email}
        workspaceHd={loaderData.workspaceHd}
        defaults={shareDefaults}
        artifactCount={loaderData.projectArtifactCount}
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
    </>
  )
}

export function MemberDetailActions({
  bare = false,
  loaderData,
  leaveFetcher,
  setOpenDialog,
  shareDefaultsActionLabel,
  showShareDefaultsAction,
}: {
  bare?: boolean
  loaderData: MemberLoaderData
  leaveFetcher: ReturnType<typeof useFetcher>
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
          variant="outline"
          size="sm"
          onClick={() => setOpenDialog('upload')}
        >
          <IconPlus size={14} aria-hidden="true" />
          {t('tb.addFile')}
        </Button>
      ) : null}
      <MemberProjectMenu
        loaderData={loaderData}
        leaveFetcher={leaveFetcher}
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
  audienceSummary,
  fileCount,
  fileUpdated,
  createdAt,
}: {
  baseVisibility: ProjectSummary['baseVisibility']
  audienceSummary: string
  fileCount: number
  fileUpdated: string | null
  createdAt: string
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
  const [openDialog, setOpenDialog] = useState<
    'upload' | 'shareDefaults' | null
  >(null)
  const { tPlural, t, locale } = useT()
  const { project, files, canPost, canManage, shareDefaults } = loaderData
  const title = project.name
  const shareDefaultsActionLabel =
    shareDefaults.length > 0
      ? t('projectShareDefaults.actionWithCount', {
          count: shareDefaults.length,
        })
      : t('projectShareDefaults.actionEmpty')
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
      externalPosting: {
        audienceCount: loaderData.audienceCount,
        externalCount: loaderData.externalAudienceCount,
        workspaceName: project.sourceWorkspaceName,
      },
    }),
    [
      project.id,
      project.name,
      project.baseVisibility,
      project.sourceWorkspaceName,
      loaderData.audienceCount,
      loaderData.externalAudienceCount,
    ],
  )
  return (
    <>
      <main className={listMainClassName}>
        <ProjectPageBreadcrumb title={title} />
        <section className={projectContextClassName}>
          <AppPageHeader>
            <AppPageHeaderMain>
              <AppPageHeaderTitleRow>
                <Layers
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
              {canManage ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setOpenDialog('shareDefaults')}
                >
                  {shareDefaultsActionLabel}
                </Button>
              ) : null}
              {canPost ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setOpenDialog('upload')}
                >
                  <IconPlus size={14} aria-hidden="true" />
                  {t('tb.addFile')}
                </Button>
              ) : null}
              {!canPost && !canManage ? (
                <span className="text-muted-foreground inline-flex items-center rounded-md border px-2 py-0.5 text-xs">
                  {t('project.sharedReadOnly')}
                </span>
              ) : null}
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
          canPin={canPost}
          canUpload={canPost}
          archived={false}
          onUpload={() => setOpenDialog('upload')}
          homeOwnerName={loaderData.user.name ?? loaderData.user.email}
        />
      </main>
      {canPost ? (
        <UploadArtifactDialog
          open={openDialog === 'upload'}
          onOpenChange={(v) => setOpenDialog(v ? 'upload' : null)}
          defaultVisibility="project"
          workspaceHd={loaderData.projectWorkspaceHd}
          availableVisibilities={['project']}
          user={loaderData.user}
          destination={uploadDestination}
        />
      ) : null}
      {canManage ? (
        <ProjectAudienceDialog
          open={openDialog === 'shareDefaults'}
          onOpenChange={(v) => setOpenDialog(v ? 'shareDefaults' : null)}
          projectId={project.id}
          canEdit={true}
          externalPostingEnabled={true}
          viewerEmail={loaderData.user.email}
          workspaceHd={loaderData.projectWorkspaceHd}
          defaults={loaderData.shareDefaults}
          artifactCount={loaderData.projectArtifactCount}
        />
      ) : null}
    </>
  )
}

function EditProjectDialog({
  open,
  onOpenChange,
  project,
  workspaceName,
  errorKey,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: ProjectSummary
  workspaceName: string
  errorKey: TKey | null
}) {
  const navigation = useNavigation()
  const { t } = useT()
  const saving = navigation.state !== 'idle'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('project.editTitle')}</DialogTitle>
          <DialogDescription>
            {t('project.editDescription', { workspaceName })}
          </DialogDescription>
        </DialogHeader>
        <Form method="post">
          <input type="hidden" name="intent" value="update-project" />
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="edit-project-name">
                {t('project.name')}
              </FieldLabel>
              <Input
                id="edit-project-name"
                name="name"
                required
                maxLength={120}
                defaultValue={project.name}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="edit-project-description">
                {t('project.description')}
              </FieldLabel>
              <Textarea
                id="edit-project-description"
                name="description"
                rows={4}
                maxLength={500}
                defaultValue={project.description ?? ''}
              />
            </Field>
            <ProjectScopeField defaultValue={project.baseVisibility} />
            {errorKey ? (
              <Alert variant="destructive">
                <AlertDescription>{t(errorKey)}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                {t('project.cancel')}
              </Button>
              <Button type="submit" disabled={saving}>
                {t('project.save')}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

function memberProjectAudienceSummary(
  project: MemberLoaderData['project'],
  shareDefaults: MemberLoaderData['shareDefaults'],
  t: ReturnType<typeof useT>['t'],
) {
  const externalShareDefaultCount = shareDefaults.filter(
    (entry) => entry.isExternal,
  ).length
  const audienceSummary =
    project.baseVisibility === 'workspace'
      ? externalShareDefaultCount > 0
        ? t('project.audience.workspacePlusExternal', {
            count: externalShareDefaultCount,
          })
        : t('project.audience.workspaceAll')
      : shareDefaults.length === 0
        ? t('project.audience.ownerOnly')
        : externalShareDefaultCount > 0
          ? t('project.audience.privateMembers', {
              count: shareDefaults.length,
              external: externalShareDefaultCount,
            })
          : t('project.audience.privateMembersInternal', {
              count: shareDefaults.length,
            })
  return audienceSummary
}

function MemberProjectMenu({
  loaderData,
  leaveFetcher,
  setOpenDialog,
}: {
  loaderData: MemberLoaderData
  leaveFetcher: ReturnType<typeof useFetcher>
  setOpenDialog: (dialog: DialogKind | null) => void
}) {
  const { t } = useT()
  return loaderData.canEditProject || loaderData.projectActivity.joined ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          type="button"
          icon={IconDots}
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
  count: number,
  t: ReturnType<typeof useT>['t'],
) {
  return count > 0
    ? t('projectShareDefaults.actionWithCount', { count })
    : t('projectShareDefaults.actionEmpty')
}
