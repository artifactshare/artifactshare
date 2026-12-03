import { REFRESH_CREDENTIAL_TTL_DAYS } from '@artifactshare/contract'
import { useSettingsEntryChangeIgnoringReplace } from '~/hooks/use-settings-entry-change-ignoring-replace'
import { useState } from 'react'
import { useFetcher, useRevalidator } from 'react-router'
import { SettingsBanner } from './settings-banner'
import { ConfirmActionDialog } from './confirm-action-dialog'
import { BotBadge } from '~/components/app/user-kind-badge'
import { TeamMuted, TeamMutedParagraph } from '~/components/form/team-muted'
import { SettingsSection } from '~/components/form/settings-section'
import { TableEmptyRow } from '~/components/form/table-empty-row'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Field, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group'
import {
  ProjectCandidatePicker,
  type ProjectCandidateOption,
} from '~/components/app/project-candidate-picker'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { useCopyState } from '~/hooks/use-copy-state'
import { useFetcherResult } from '~/hooks/use-fetcher-result'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import { writeClipboardText } from '~/lib/clipboard'
import { BOT_UNUSED_NOTICE_DAYS } from '~/lib/bot-inventory'
import type { TKey } from '~/i18n/messages'
import type { WorkspaceBotRow } from '~/services/bot/bot-members.server'

export type BotActionResponse = {
  ok: boolean
  botUserId?: string
  email?: string
  token?: string
  code: string
  intent: string
}

const REISSUE_ERROR_OVERRIDES: Record<string, TKey> = {
  'bot-destination-invalid': 'team.bots.error.reissue-destination-gone',
  'bot-conflict': 'team.bots.error.reissue-conflict',
}

const ERROR_KEYS: Record<string, TKey> = {
  'submission-interrupted': 'settings.submissionInterrupted',
  'bot-name-invalid': 'team.bots.error.bot-name-invalid',
  'bot-role-invalid': 'project.bots.error.bot-role-invalid',
  'bot-destination-invalid': 'team.bots.error.bot-destination-invalid',
  'bot-limit-reached': 'team.bots.error.bot-limit-reached',
  'bot-conflict': 'team.bots.error.bot-conflict',
  'bot-stopped': 'team.bots.error.bot-stopped',
  'bot-used': 'team.bots.error.bot-used',
  'feature-not-available': 'team.bots.error.feature-not-available',
  forbidden: 'team.bots.error.forbidden',
}

export function botStatus(
  bot: Pick<WorkspaceBotRow, 'botStoppedAt' | 'credentialLive'>,
): 'stopped' | 'expired' | 'active' {
  if (bot.botStoppedAt !== null) return 'stopped'
  if (!bot.credentialLive) return 'expired'
  return 'active'
}

export function BotSection({
  bots,
  canCreate,
}: {
  bots: WorkspaceBotRow[]
  canCreate: boolean
}) {
  const formatRelative = useRelativeTime()
  const { t, locale } = useT()
  const [notice, setNotice] = useState<{ intent: string; text: string } | null>(
    null,
  )
  useSettingsEntryChangeIgnoringReplace(() => setNotice(null))
  const [createOpen, setCreateOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<WorkspaceBotRow | null>(null)
  const [stopTarget, setStopTarget] = useState<WorkspaceBotRow | null>(null)
  const [cancelTarget, setCancelTarget] = useState<WorkspaceBotRow | null>(null)
  const [reissueTarget, setReissueTarget] = useState<WorkspaceBotRow | null>(
    null,
  )

  return (
    <SettingsSection
      headingId="bots-heading"
      title={t('team.bots')}
      description={t('team.bots.body')}
    >
      <div
        role="status"
        data-bot-result={notice?.intent}
        className="empty:sr-only"
      >
        {notice ? (
          <SettingsBanner kind="success" announce={false}>
            {notice.text}
          </SettingsBanner>
        ) : null}
      </div>
      {canCreate ? (
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setNotice(null)
              setCreateOpen(true)
            }}
          >
            {t('team.bots.add')}
          </Button>
        </div>
      ) : null}
      <Table>
        <TableHeader className="hidden md:table-header-group">
          <TableRow>
            <TableHead>{t('team.bots.name')}</TableHead>
            <TableHead>{t('team.bots.destination')}</TableHead>
            <TableHead>{t('team.bots.lastUsed')}</TableHead>
            <TableHead>{t('team.members.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {bots.length === 0 ? (
            <TableEmptyRow colSpan={4}>{t('team.bots.empty')}</TableEmptyRow>
          ) : (
            bots.map((bot) => {
              const status = botStatus(bot)
              return (
                <TableRow
                  id={`bot-row-${bot.id}`}
                  tabIndex={-1}
                  key={bot.id}
                  data-testid="bot-row"
                  className="flex min-w-0 flex-col md:table-row"
                >
                  <TableCell className="min-w-0 max-md:w-full max-md:whitespace-normal">
                    <div className="flex flex-col gap-[var(--spacing-1)]">
                      <span className="flex flex-wrap items-center gap-[var(--spacing-2)]">
                        <span className="min-w-0 max-md:max-w-full max-md:[overflow-wrap:anywhere]">
                          {bot.name}
                        </span>
                        <BotBadge />
                        <BotStatusBadge status={status} />
                      </span>
                      <CopyableEmail email={bot.email} />
                      <div className="whitespace-normal md:hidden">
                        <BotDestinations bot={bot} />
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <BotDestinations bot={bot} />
                  </TableCell>
                  <TableCell className="min-w-0 max-md:w-full max-md:whitespace-normal">
                    <TeamMuted>
                      <span className="md:hidden">
                        {t('team.bots.lastUsed')}:{' '}
                      </span>
                      {bot.lastUsedAt
                        ? formatRelative(bot.lastUsedAt, locale)
                        : t('team.bots.neverUsed')}
                    </TeamMuted>
                    {bot.autoStopAt ? (
                      <TeamMutedParagraph>
                        {t('team.bots.autoStop', {
                          days: BOT_UNUSED_NOTICE_DAYS,
                          date: new Date(bot.autoStopAt).toLocaleDateString(
                            locale === 'ja' ? 'ja-JP' : 'en-US',
                            { timeZone: 'UTC' },
                          ),
                        })}
                      </TeamMutedParagraph>
                    ) : null}
                  </TableCell>
                  <TableCell className="min-w-0 max-md:w-full max-md:whitespace-normal">
                    {status !== 'stopped' || bot.cancelable ? (
                      <div className="flex flex-wrap gap-[var(--spacing-2)]">
                        {status !== 'stopped' ? (
                          <>
                            {bot.destinationsEditable !== false ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                id={`bot-destinations-${bot.id}`}
                                onClick={() => {
                                  setNotice(null)
                                  setEditTarget(bot)
                                }}
                              >
                                {t('team.bots.editDestinations')}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              id={`bot-reissue-${bot.id}`}
                              onClick={() => {
                                setNotice(null)
                                setReissueTarget(bot)
                              }}
                            >
                              {t('team.bots.reissue')}
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              id={`bot-stop-${bot.id}`}
                              onClick={() => {
                                setNotice(null)
                                setStopTarget(bot)
                              }}
                            >
                              {t('team.bots.stop')}
                            </Button>
                          </>
                        ) : null}
                        {bot.cancelable ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            id={`bot-cancel-${bot.id}`}
                            onClick={() => {
                              setNotice(null)
                              setCancelTarget(bot)
                            }}
                          >
                            {t('team.bots.cancel')}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              )
            })
          )}
        </TableBody>
      </Table>

      {editTarget ? (
        <BotDestinationDialog
          key={editTarget.id}
          bot={editTarget}
          onSaved={() =>
            setNotice({ intent: 'destinations', text: t('team.status.ok') })
          }
          onClose={() => setEditTarget(null)}
        />
      ) : null}
      {canCreate ? (
        <BotCreateDialog
          onCreated={() =>
            setNotice({ intent: 'create', text: t('team.status.ok') })
          }
          open={createOpen}
          onOpenChange={setCreateOpen}
        />
      ) : null}

      {cancelTarget ? (
        <BotActionDialog
          key={cancelTarget.id}
          bot={cancelTarget}
          intent="cancel"
          onSuccess={() =>
            setNotice({
              intent: 'cancel',
              text: t('team.bots.cancel.success', {
                name: cancelTarget.name ?? '',
              }),
            })
          }
          onClose={() => setCancelTarget(null)}
        />
      ) : null}
      {stopTarget ? (
        <BotActionDialog
          key={stopTarget.id}
          bot={stopTarget}
          intent="stop"
          onSuccess={() =>
            setNotice({
              intent: 'stop',
              text: t('team.bots.stop.success', {
                name: stopTarget.name ?? '',
              }),
            })
          }
          onClose={() => setStopTarget(null)}
        />
      ) : null}
      {reissueTarget ? (
        <BotActionDialog
          key={reissueTarget.id}
          bot={reissueTarget}
          intent="reissue"
          onSuccess={() =>
            setNotice({ intent: 'reissue', text: t('team.status.ok') })
          }
          onClose={() => setReissueTarget(null)}
        />
      ) : null}
    </SettingsSection>
  )
}

export function BotActionDialog({
  bot,
  intent,
  action = '/settings/bots',
  errorOverrides,
  onSuccess,
  onClose,
}: {
  bot: WorkspaceBotRow
  onSuccess?: () => void
  intent: 'stop' | 'cancel' | 'reissue'
  action?: string
  errorOverrides?: Record<string, TKey>
  onClose: () => void
}) {
  const { t } = useT()
  const fetcher = useFetcher<BotActionResponse>()
  const pending = fetcher.state !== 'idle'
  const complete = !pending && fetcher.data?.ok
  const token = complete ? fetcher.data?.token : undefined
  useFetcherResult(fetcher, (data) => {
    if (data.ok && !data.token) onClose()
  })
  if (token)
    return (
      <BotTokenDialog
        token={token}
        onClose={onClose}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const target =
            document.getElementById(`bot-reissue-${bot.id}`) ??
            document.getElementById('bots-heading')
          target?.focus()
          onSuccess?.()
        }}
      />
    )
  return (
    <ConfirmActionDialog
      open
      returnFocusId={
        complete && intent !== 'reissue'
          ? intent === 'stop'
            ? `bot-row-${bot.id}`
            : 'bots-heading'
          : `bot-${intent}-${bot.id}`
      }
      fallbackFocusId="bots-heading"
      afterCloseFocus={complete ? onSuccess : undefined}
      awaitResult
      destructive={intent !== 'reissue'}
      dismissLabel={intent === 'cancel' ? t('team.bots.keep') : undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        void fetcher.submit(
          { intent, botUserId: bot.id },
          {
            method: 'post',
            action,
            encType: 'application/json',
          },
        )
      }}
      title={t(`team.bots.${intent}Confirm.title`, { name: bot.name ?? '' })}
      description={t(`team.bots.${intent}Confirm.body`)}
      action={t(`team.bots.${intent}Confirm.action`)}
      pending={pending}
      pendingLabel={t(`team.bots.${intent}Confirm.pending`)}
      result={
        <FetcherError
          fetcher={fetcher}
          variant={intent === 'reissue' ? 'reissue' : 'create'}
          overrides={errorOverrides}
        />
      }
    />
  )
}

function BotDestination({ bot }: { bot: WorkspaceBotRow }) {
  const { t } = useT()
  if (bot.projectName) return <span>{bot.projectName}</span>
  if (bot.projectNameSnapshot) {
    return (
      <TeamMuted>
        {t('team.bots.destinationDeleted', { name: bot.projectNameSnapshot })}
      </TeamMuted>
    )
  }
  return <TeamMuted>—</TeamMuted>
}

export function BotStatusBadge({
  status,
}: {
  status: 'stopped' | 'expired' | 'active'
}) {
  const { t } = useT()
  if (status === 'stopped') {
    return <Badge variant="muted">{t('team.bots.status.stopped')}</Badge>
  }
  if (status === 'expired') {
    return <Badge variant="warning">{t('team.bots.status.expired')}</Badge>
  }
  return <Badge variant="success">{t('team.bots.status.active')}</Badge>
}

function CopyableEmail({ email }: { email: string }) {
  const { t } = useT()
  const { state, copy } = useCopyState(email, { resetMs: 1500 })
  return (
    <Button
      type="button"
      variant="link"
      className="text-muted-foreground h-auto w-fit max-w-full justify-start p-0 text-left text-xs font-normal [overflow-wrap:anywhere] whitespace-normal"
      title={t('team.bots.copyEmail')}
      onClick={copy}
    >
      {state === 'copied' ? t('team.bots.emailCopied') : email}
    </Button>
  )
}

export function FetcherError({
  fetcher,
  variant = 'create',
  overrides = {},
}: {
  fetcher: { state: string; data?: BotActionResponse }
  variant?: 'create' | 'reissue'
  overrides?: Record<string, TKey>
}) {
  const { t } = useT()
  if (fetcher.state !== 'idle') return null
  const code = !fetcher.data?.ok && fetcher.data?.code
  if (!code) return null
  const key =
    overrides[code] ??
    (variant === 'reissue' ? REISSUE_ERROR_OVERRIDES[code] : undefined) ??
    ERROR_KEYS[code] ??
    'team.bots.error.generic'
  return <SettingsBanner kind="error">{t(key)}</SettingsBanner>
}

type SelectedDestination = { id: string; name: string; unavailable?: boolean }

function BotDestinationSelection({
  projects,
  primary,
  onProjectsChange,
  onPrimaryChange,
  pending,
  excludedProjectIds = [],
}: {
  projects: SelectedDestination[]
  primary: string
  onProjectsChange: (projects: SelectedDestination[]) => void
  onPrimaryChange: (id: string) => void
  pending: boolean
  excludedProjectIds?: string[]
}) {
  const { t } = useT()
  const [candidate, setCandidate] = useState<ProjectCandidateOption | null>(
    null,
  )
  return (
    <fieldset
      disabled={pending}
      className="flex min-w-0 flex-col gap-[var(--spacing-3)]"
    >
      <legend className="text-sm font-medium">
        {t('team.bots.destination')}
      </legend>
      {projects.length === 0 ? (
        <TeamMutedParagraph>
          {t('team.bots.emptyDestinations')}
        </TeamMutedParagraph>
      ) : null}
      <RadioGroup
        value={primary}
        onValueChange={onPrimaryChange}
        className="gap-[var(--spacing-3)]"
      >
        {projects.map((project) => (
          <div
            key={project.id}
            className="flex items-center justify-between gap-[var(--spacing-2)]"
          >
            <label className="flex items-center gap-[var(--spacing-2)]">
              <RadioGroupItem
                value={project.id}
                disabled={project.unavailable && primary !== project.id}
              />
              {project.name}{' '}
              {primary === project.id ? `(${t('team.bots.primary')})` : ''}
              {project.unavailable ? ` · ${t('team.bots.unavailable')}` : ''}
            </label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={t('team.bots.removeDestinationLabel', {
                name: project.name,
              })}
              disabled={projects.length === 1 || primary === project.id}
              onClick={() =>
                onProjectsChange(projects.filter((p) => p.id !== project.id))
              }
            >
              {t('team.bots.removeDestination')}
            </Button>
          </div>
        ))}
      </RadioGroup>
      <Field>
        <FieldLabel id="bot-add-destination-label">
          {t('team.bots.add.destinationLabel')}
        </FieldLabel>
        <ProjectCandidatePicker
          id="bot-add-destination"
          ariaLabelledBy="bot-add-destination-label"
          purpose="bot-destination"
          excludedProjectIds={[
            ...projects.map((project) => project.id),
            ...excludedProjectIds,
          ]}
          value={candidate}
          onChange={setCandidate}
        />
        <Button
          type="button"
          variant="outline"
          disabled={!candidate || projects.some((p) => p.id === candidate.id)}
          onClick={() => {
            if (!candidate) return
            onProjectsChange([...projects, candidate])
            if (!primary) onPrimaryChange(candidate.id)
            setCandidate(null)
          }}
        >
          {t('team.bots.addDestination')}
        </Button>
      </Field>
      {projects.length > 0 ? (
        <TeamMutedParagraph>{t('team.bots.primaryHint')}</TeamMutedParagraph>
      ) : null}
    </fieldset>
  )
}

type ViewerProject = { id: string; name: string }

function BotViewerProjectSelection({
  projects,
  destinationIds,
  onProjectsChange,
  pending,
}: {
  projects: ViewerProject[]
  destinationIds: string[]
  onProjectsChange: (projects: ViewerProject[]) => void
  pending: boolean
}) {
  const { t } = useT()
  const [candidate, setCandidate] = useState<ProjectCandidateOption | null>(
    null,
  )
  return (
    <fieldset
      disabled={pending}
      className="flex min-w-0 flex-col gap-[var(--spacing-3)]"
    >
      <legend className="text-sm font-medium">
        {t('team.bots.viewerProjects')}
      </legend>
      <TeamMutedParagraph>
        {t('team.bots.viewerProjectsHint')}
      </TeamMutedParagraph>
      {projects.length === 0 ? (
        <TeamMutedParagraph>
          {t('team.bots.emptyViewerProjects')}
        </TeamMutedParagraph>
      ) : null}
      {projects.map((project) => (
        <div
          key={project.id}
          className="flex items-center justify-between gap-[var(--spacing-2)]"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {project.name}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t('team.bots.removeDestinationLabel', {
              name: project.name,
            })}
            onClick={() =>
              onProjectsChange(projects.filter((p) => p.id !== project.id))
            }
          >
            {t('team.bots.removeDestination')}
          </Button>
        </div>
      ))}
      <Field>
        <FieldLabel id="bot-add-viewer-project-label">
          {t('team.bots.add.destinationLabel')}
        </FieldLabel>
        <ProjectCandidatePicker
          id="bot-add-viewer-project"
          ariaLabelledBy="bot-add-viewer-project-label"
          purpose="bot-destination"
          excludedProjectIds={[
            ...destinationIds,
            ...projects.map((project) => project.id),
          ]}
          value={candidate}
          onChange={setCandidate}
        />
        <Button
          type="button"
          variant="outline"
          disabled={!candidate}
          onClick={() => {
            if (!candidate) return
            onProjectsChange([
              ...projects,
              { id: candidate.id, name: candidate.name },
            ])
            setCandidate(null)
          }}
        >
          {t('team.bots.addViewerProject')}
        </Button>
      </Field>
    </fieldset>
  )
}

function BotDestinations({ bot }: { bot: WorkspaceBotRow }) {
  const { t } = useT()
  return (
    <>
      {bot.approvedProjects?.length ? (
        bot.approvedProjects.map((project) => (
          <div data-available={!project.unavailable} key={project.id}>
            {project.name}
            {project.id === bot.projectId ? ` · ${t('team.bots.primary')}` : ''}
            {project.unavailable ? ` · ${t('team.bots.unavailable')}` : ''}
          </div>
        ))
      ) : bot.viewerProjects?.length ? null : (
        <BotDestination bot={bot} />
      )}
      {bot.viewerProjects?.map((project) => (
        <div key={project.id}>
          {project.name} · {t('projectShareDefaults.role.viewer')}
        </div>
      ))}
      {bot.issuedFor ? (
        <TeamMuted>
          {t('team.bots.issuedFor', {
            project: bot.issuedFor.projectName,
            name:
              bot.issuedFor.issuedByName ?? bot.issuedFor.issuedByEmail ?? '—',
          })}
        </TeamMuted>
      ) : null}
    </>
  )
}

function BotDestinationDialog({
  bot,
  onClose,
  onSaved,
}: {
  bot: WorkspaceBotRow
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useT()
  const { revalidate, state: refreshState } = useRevalidator()
  const fetcher = useFetcher<BotActionResponse>()
  const [projects, setProjects] = useState<SelectedDestination[]>(
    bot.approvedProjects ?? [],
  )
  const [primary, setPrimary] = useState(bot.projectId ?? '')
  const [viewerProjects, setViewerProjects] = useState<ViewerProject[]>(
    bot.viewerProjects ?? [],
  )
  const pending = fetcher.state !== 'idle'
  useFetcherResult(fetcher, (data) => {
    if (data.ok) onClose()
    else if (data.intent === 'destinations' && data.code === 'bot-conflict')
      void revalidate()
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending && refreshState === 'idle') onClose()
      }}
    >
      <DialogContent
        className="max-h-dvh overflow-y-auto"
        onCloseAutoFocus={() => {
          document.getElementById(`bot-destinations-${bot.id}`)?.focus()
          if (fetcher.data?.ok) onSaved()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('team.bots.editDestinations')}</DialogTitle>
          <DialogDescription>
            {bot.name} · {t('team.bots.add.destinationHint')}
          </DialogDescription>
        </DialogHeader>
        <BotDestinationSelection
          projects={projects}
          primary={primary}
          onProjectsChange={setProjects}
          onPrimaryChange={setPrimary}
          pending={pending}
          excludedProjectIds={viewerProjects.map((project) => project.id)}
        />
        <BotViewerProjectSelection
          projects={viewerProjects}
          destinationIds={projects.map((project) => project.id)}
          onProjectsChange={setViewerProjects}
          pending={pending}
        />
        <FetcherError
          fetcher={fetcher}
          overrides={{
            'bot-conflict': 'team.bots.error.destinations-conflict',
          }}
        />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending || refreshState !== 'idle'}
            onClick={onClose}
          >
            {t('team.bots.close')}
          </Button>
          <Button
            type="button"
            disabled={
              pending ||
              !primary ||
              !projects.length ||
              fetcher.data?.code === 'bot-conflict' ||
              Boolean(fetcher.data?.ok)
            }
            onClick={() =>
              fetcher.submit(
                {
                  intent: 'destinations',
                  botUserId: bot.id,
                  projectId: primary,
                  projectIds: projects.map((p) => p.id),
                  viewerProjectIds: viewerProjects.map((p) => p.id),
                  revision: bot.destinationRevision ?? '',
                },
                {
                  method: 'post',
                  action: '/settings/bots',
                  encType: 'application/json',
                },
              )
            }
          >
            {t('team.bots.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function BotCreateDialog({
  onCreated,
  open,
  onOpenChange,
}: {
  onCreated: () => void
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useT()
  const fetcher = useFetcher<BotActionResponse>()
  const [name, setName] = useState('')
  const [projects, setProjects] = useState<SelectedDestination[]>([])
  const [primary, setPrimary] = useState('')
  const [dismissedToken, setDismissedToken] = useState<string | null>(null)
  const token =
    fetcher.state === 'idle' &&
    fetcher.data?.token &&
    fetcher.data.token !== dismissedToken
      ? fetcher.data.token
      : null

  const pending = fetcher.state !== 'idle'
  return (
    <>
      <Dialog open={open && !token} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-dvh overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('team.bots.add.title')}</DialogTitle>
            <DialogDescription>
              {t('team.bots.add.destinationHint')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex min-w-0 flex-col gap-[var(--spacing-4)]">
            <Field>
              <FieldLabel htmlFor="bot-name">
                {t('team.bots.add.nameLabel')}
              </FieldLabel>
              <Input
                id="bot-name"
                value={name}
                maxLength={30}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <BotDestinationSelection
              projects={projects}
              primary={primary}
              onProjectsChange={setProjects}
              onPrimaryChange={setPrimary}
              pending={pending}
            />
            <FetcherError fetcher={fetcher} />
          </div>
          <DialogFooter>
            {(!name.trim() || !primary) && (
              <TeamMutedParagraph id="bot-create-guidance">
                {t(
                  !name.trim()
                    ? 'team.bots.add.nameRequired'
                    : 'team.bots.add.primaryRequired',
                )}
              </TeamMutedParagraph>
            )}
            <Button
              type="button"
              aria-describedby={
                !name.trim() || !primary ? 'bot-create-guidance' : undefined
              }
              disabled={pending || !name.trim() || !primary}
              onClick={() =>
                fetcher.submit(
                  {
                    intent: 'create',
                    name,
                    projectId: primary,
                    projectIds: projects.map((p) => p.id),
                  },
                  {
                    method: 'post',
                    action: '/settings/bots',
                    encType: 'application/json',
                  },
                )
              }
            >
              {t('team.bots.add.submit')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {token ? (
        <BotTokenDialog
          onShown={onCreated}
          token={token}
          onClose={() => {
            setDismissedToken(token)
            setName('')
            setProjects([])
            setPrimary('')
            onOpenChange(false)
          }}
        />
      ) : null}
    </>
  )
}

export function BotTokenDialog({
  token,
  onShown,
  onCloseAutoFocus,
  onClose,
}: {
  onCloseAutoFocus?: (event: Event) => void
  onShown?: () => void
  token: string
  onClose: () => void
}) {
  const { t } = useT()
  const [copied, setCopied] = useState(false)
  const [stored, setStored] = useState(false)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && stored) onClose()
      }}
    >
      <DialogContent
        className="max-h-dvh overflow-y-auto"
        onOpenAutoFocus={onShown}
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={stored}
      >
        <DialogHeader>
          <DialogTitle>{t('team.bots.token.title')}</DialogTitle>
          <DialogDescription>{t('team.bots.token.body')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-[var(--spacing-3)]">
          <code
            data-testid="bot-token"
            className="bg-muted rounded-md p-[var(--spacing-3)] text-xs break-all"
          >
            {token}
          </code>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              void writeClipboardText(token).then((ok) => setCopied(ok))
            }}
          >
            {copied ? t('team.bots.token.copied') : t('team.bots.token.copy')}
          </Button>
          <TeamMutedParagraph>
            {t('team.bots.token.boundary')}
          </TeamMutedParagraph>
          <TeamMutedParagraph>
            {t('team.bots.token.expiry', {
              days: REFRESH_CREDENTIAL_TTL_DAYS,
            })}
          </TeamMutedParagraph>
          <TeamMutedParagraph>
            {t('team.bots.token.stdin')}
            <code className="block break-words">
              {`printf '%s' "$TOKEN" | artifactshare profiles import-token --profile bot`}
            </code>
          </TeamMutedParagraph>
          <label className="flex items-center gap-[var(--spacing-2)] text-sm">
            <Checkbox
              checked={stored}
              onCheckedChange={(checked) => setStored(checked === true)}
            />
            {t('team.bots.token.confirm')}
          </label>
        </div>
        <DialogFooter>
          <Button type="button" disabled={!stored} onClick={onClose}>
            {t('team.bots.token.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
