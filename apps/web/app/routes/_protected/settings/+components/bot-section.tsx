import {
  CLI_INVOCATION,
  REFRESH_CREDENTIAL_TTL_DAYS,
} from '@artifactshare/contract'
import { useSettingsEntryChangeIgnoringReplace } from '~/hooks/use-settings-entry-change-ignoring-replace'
import { useState } from 'react'
import { useFetcher } from 'react-router'
import { SettingsBanner } from './settings-banner'
import { ConfirmActionDialog } from './confirm-action-dialog'
import { RecipientPicker } from './recipient-picker'
import { TeamActions } from './team-actions'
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
import {
  ProjectCandidatePicker,
  type ProjectCandidateOption,
} from '~/components/app/project-candidate-picker'
import { useRoleLabel } from '~/components/app/project-audience-roles'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { useFetcherResult } from '~/hooks/use-fetcher-result'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import { writeClipboardText } from '~/lib/clipboard'
import { BOT_UNUSED_NOTICE_DAYS } from '~/lib/bot-inventory'
import type { TKey } from '~/i18n/messages'
import type { BotProjectRole, WorkspaceBotRow } from '~/modules/membership'
import { BotRowMenu } from './bot-row-menu'

export type BotActionResponse = {
  ok: boolean
  botUserId?: string
  email?: string
  token?: string
  code: string
  intent: string
}

const nameOnOneLine =
  'truncate max-md:overflow-visible max-md:[overflow-wrap:anywhere] max-md:whitespace-normal'

const REISSUE_ERROR_OVERRIDES: Record<string, TKey> = {
  'bot-destination-invalid': 'team.bots.error.reissue-destination-gone',
  'bot-conflict': 'team.bots.error.reissue-conflict',
}

const ERROR_KEYS: Record<string, TKey> = {
  'submission-interrupted': 'settings.submissionInterrupted',
  'not-found': 'team.bots.error.not-found',
  'bot-name-invalid': 'team.bots.error.bot-name-invalid',
  'bot-name-taken': 'team.bots.error.bot-name-taken',
  'bot-role-invalid': 'project.bots.error.bot-role-invalid',
  'bot-destination-invalid': 'team.bots.error.bot-destination-invalid',
  'bot-owner-invalid': 'team.bots.error.bot-owner-invalid',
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
  currentUser,
}: {
  bots: WorkspaceBotRow[]
  canCreate: boolean
  currentUser: { id: string; name: string | null; email: string }
}) {
  const formatRelative = useRelativeTime()
  const { t, locale } = useT()
  const [notice, setNotice] = useState<{ intent: string; text: string } | null>(
    null,
  )
  useSettingsEntryChangeIgnoringReplace(() => setNotice(null))
  const [createOpen, setCreateOpen] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<{
    bot: WorkspaceBotRow
    project: BotProjectRole
  } | null>(null)
  const [stopTarget, setStopTarget] = useState<WorkspaceBotRow | null>(null)
  const [cancelTarget, setCancelTarget] = useState<WorkspaceBotRow | null>(null)
  const [reissueTarget, setReissueTarget] = useState<WorkspaceBotRow | null>(
    null,
  )
  const [ownerTarget, setOwnerTarget] = useState<WorkspaceBotRow | null>(null)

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
            <TableHead>{t('team.bots.projects')}</TableHead>
            <TableHead>{t('team.bots.owner')}</TableHead>
            <TableHead>{t('team.bots.lastUsed')}</TableHead>
            <TableHead className="text-right">
              {t('team.members.actions')}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {bots.length === 0 ? (
            <TableEmptyRow colSpan={5}>{t('team.bots.empty')}</TableEmptyRow>
          ) : (
            bots.map((bot) => {
              const status = botStatus(bot)
              return (
                <TableRow
                  id={`bot-row-${bot.id}`}
                  tabIndex={-1}
                  key={bot.id}
                  data-testid="bot-row"
                  className="flex min-w-0 flex-col max-md:relative md:table-row"
                >
                  <TableCell className="min-w-0 max-md:w-full max-md:pr-10 max-md:whitespace-normal">
                    <Inline gap="2" align="center" className="min-w-0">
                      <span
                        className={nameOnOneLine}
                        title={bot.name ?? bot.email}
                      >
                        {bot.name}
                      </span>
                      <BotStatusBadge status={status} />
                    </Inline>
                  </TableCell>
                  <TableCell className="min-w-0 max-md:w-full max-md:whitespace-normal">
                    <TeamMuted className="md:hidden">
                      {t('team.bots.projects')}:
                    </TeamMuted>
                    <BotProjects
                      bot={bot}
                      onRemove={
                        status === 'stopped'
                          ? null
                          : (project) => {
                              setNotice(null)
                              setRemoveTarget({ bot, project })
                            }
                      }
                    />
                  </TableCell>
                  <TableCell className="min-w-0 max-md:w-full max-md:whitespace-normal">
                    <TeamMuted className="md:hidden">
                      {t('team.bots.owner')}:
                    </TeamMuted>
                    <BotOwner bot={bot} />
                  </TableCell>
                  <TableCell className="min-w-0 max-md:w-full max-md:whitespace-normal">
                    <Stack gap="0.5" className="md:max-w-56">
                      <TeamMuted className="md:hidden">
                        {t('team.bots.lastUsed')}:
                      </TeamMuted>
                      <TeamMuted>
                        {bot.lastUsedAt
                          ? formatRelative(bot.lastUsedAt, locale)
                          : t('team.bots.neverUsed')}
                      </TeamMuted>
                      {bot.autoStopAt ? (
                        <TeamMuted className="whitespace-normal">
                          {t('team.bots.autoStop', {
                            days: BOT_UNUSED_NOTICE_DAYS,
                            date: new Date(bot.autoStopAt).toLocaleDateString(
                              locale === 'ja' ? 'ja-JP' : 'en-US',
                              { timeZone: 'UTC' },
                            ),
                          })}
                        </TeamMuted>
                      ) : null}
                    </Stack>
                  </TableCell>
                  <TableCell className="min-w-0 max-md:absolute max-md:top-0 max-md:right-0 max-md:w-auto max-md:whitespace-normal">
                    <TeamActions>
                      <BotRowMenu
                        name={bot.name ?? bot.email}
                        triggerId={`bot-menu-${bot.id}`}
                        actions={[
                          ...(status !== 'stopped'
                            ? [
                                {
                                  key: 'reissue',
                                  label: 'team.bots.reissue' as const,
                                  onSelect: () => {
                                    setNotice(null)
                                    setReissueTarget(bot)
                                  },
                                },
                              ]
                            : []),
                          ...(bot.viewerCanControl
                            ? [
                                {
                                  key: 'transfer-owner',
                                  label: 'team.bots.owner.change' as const,
                                  onSelect: () => {
                                    setNotice(null)
                                    setOwnerTarget(bot)
                                  },
                                },
                              ]
                            : []),
                          ...(status !== 'stopped'
                            ? [
                                {
                                  key: 'stop',
                                  label: 'team.bots.stop' as const,
                                  destructive: true,
                                  onSelect: () => {
                                    setNotice(null)
                                    setStopTarget(bot)
                                  },
                                },
                              ]
                            : []),
                          ...(bot.cancelable
                            ? [
                                {
                                  key: 'cancel',
                                  label: 'team.bots.cancel' as const,
                                  destructive: true,
                                  onSelect: () => {
                                    setNotice(null)
                                    setCancelTarget(bot)
                                  },
                                },
                              ]
                            : []),
                        ]}
                      />
                    </TeamActions>
                  </TableCell>
                </TableRow>
              )
            })
          )}
        </TableBody>
      </Table>

      {removeTarget ? (
        <BotRemoveProjectDialog
          key={`${removeTarget.bot.id}-${removeTarget.project.id}`}
          bot={removeTarget.bot}
          project={removeTarget.project}
          onSuccess={() =>
            setNotice({
              intent: 'remove-project',
              text: t('team.bots.removeProject.success', {
                name: removeTarget.bot.name ?? removeTarget.bot.email,
                project: removeTarget.project.name,
              }),
            })
          }
          onClose={() => setRemoveTarget(null)}
        />
      ) : null}
      {ownerTarget ? (
        <BotChangeOwnerDialog
          key={`owner-${ownerTarget.id}`}
          bot={ownerTarget}
          currentUser={currentUser}
          triggerId={`bot-menu-${ownerTarget.id}`}
          onSuccess={() =>
            setNotice({
              intent: 'transfer-owner',
              text: t('team.bots.owner.change.success', {
                name: ownerTarget.name ?? ownerTarget.email,
              }),
            })
          }
          onClose={() => setOwnerTarget(null)}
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
          triggerId={`bot-menu-${cancelTarget.id}`}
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
          triggerId={`bot-menu-${stopTarget.id}`}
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
          triggerId={`bot-menu-${reissueTarget.id}`}
          onSuccess={() =>
            setNotice({ intent: 'reissue', text: t('team.status.ok') })
          }
          onClose={() => setReissueTarget(null)}
        />
      ) : null}
    </SettingsSection>
  )
}

const CONFIRM_COPY = {
  stop: 'stop',
  cancel: 'cancel',
  reissue: 'reissue',
  'remove-project': 'removeProject',
} as const

export function BotActionDialog({
  bot,
  intent,
  vars,
  action = '/settings/bots',
  errorOverrides,
  triggerId,
  onSuccess,
  onClose,
}: {
  bot: WorkspaceBotRow
  onSuccess?: () => void
  intent: 'stop' | 'cancel' | 'reissue' | 'remove-project'
  vars?: Record<string, string>
  action?: string
  errorOverrides?: Record<string, TKey>
  triggerId: string
  onClose: () => void
}) {
  const { t } = useT()
  const copy = CONFIRM_COPY[intent]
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
            document.getElementById(triggerId) ??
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
          : triggerId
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
      title={t(`team.bots.${copy}Confirm.title`, {
        name: bot.name ?? bot.email,
        ...vars,
      })}
      description={t(`team.bots.${copy}Confirm.body`)}
      action={t(`team.bots.${copy}Confirm.action`)}
      pending={pending}
      pendingLabel={t(`team.bots.${copy}Confirm.pending`)}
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

function BotProjects({
  bot,
  onRemove,
}: {
  bot: WorkspaceBotRow
  onRemove: ((project: BotProjectRole) => void) | null
}) {
  const { t } = useT()
  const roleLabel = useRoleLabel()
  if (bot.projectRoles.length === 0)
    return <TeamMuted>{t('team.bots.noProjects')}</TeamMuted>
  return (
    <Stack gap="0.5" asChild>
      <ul>
        {bot.projectRoles.map((project) => (
          <Inline
            key={project.id}
            gap="2"
            align="center"
            justify="between"
            asChild
          >
            <li
              data-testid="bot-project"
              data-archived={project.archived}
              className="min-w-0"
            >
              <span className={nameOnOneLine} title={project.name}>
                {project.name}
              </span>
              <Inline gap="1" align="center" className="shrink-0">
                <TeamMuted>
                  {roleLabel(project.role)}
                  {project.archived
                    ? ` · ${t('team.bots.archivedProject')}`
                    : ''}
                </TeamMuted>
                {onRemove ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    id={`bot-remove-project-${bot.id}-${project.id}`}
                    aria-label={t('team.bots.removeProjectLabel', {
                      name: bot.name ?? bot.email,
                      project: project.name,
                    })}
                    onClick={() => onRemove(project)}
                  >
                    {t('team.bots.removeProject')}
                  </Button>
                ) : null}
              </Inline>
            </li>
          </Inline>
        ))}
      </ul>
    </Stack>
  )
}

function BotOwner({ bot }: { bot: WorkspaceBotRow }) {
  const { t, locale } = useT()
  const ownership = bot.ownership
  const autoStopAt = ownership.state === 'owned' ? null : ownership.autoStopAt
  return (
    <Stack
      gap="0.5"
      className="min-w-0"
      data-testid="bot-owner"
      data-owner-state={ownership.state}
    >
      {ownership.state === 'ownerless' ? (
        <TeamMuted>{t('team.bots.owner.none')}</TeamMuted>
      ) : (
        <span
          className={nameOnOneLine}
          title={ownership.owner.name ?? ownership.owner.email}
        >
          {ownership.owner.name ?? ownership.owner.email}
        </span>
      )}
      {ownership.state !== 'owned' ? (
        <TeamMuted className="whitespace-normal">
          {autoStopAt
            ? t('team.bots.owner.leftStops', {
                date: new Date(autoStopAt).toLocaleDateString(
                  locale === 'ja' ? 'ja-JP' : 'en-US',
                  { timeZone: 'UTC' },
                ),
              })
            : t('team.bots.owner.left')}
        </TeamMuted>
      ) : null}
    </Stack>
  )
}

export function BotChangeOwnerDialog({
  bot,
  currentUser,
  action = '/settings/bots',
  triggerId,
  onSuccess,
  onClose,
}: {
  bot: WorkspaceBotRow
  currentUser: { id: string; name: string | null; email: string }
  action?: string
  triggerId: string
  onSuccess: () => void
  onClose: () => void
}) {
  const { t } = useT()
  const fetcher = useFetcher<BotActionResponse>()
  const [selection, setSelection] = useState<string | null>(null)
  const ownerUserId = selection ?? currentUser.id
  const pending = fetcher.state !== 'idle'
  const complete = !pending && fetcher.data?.ok
  useFetcherResult(fetcher, (data) => {
    if (data.ok) onClose()
  })
  return (
    <ConfirmActionDialog
      open
      returnFocusId={complete ? `bot-row-${bot.id}` : triggerId}
      fallbackFocusId="bots-heading"
      afterCloseFocus={complete ? onSuccess : undefined}
      awaitResult
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        void fetcher.submit(
          { intent: 'transfer-owner', botUserId: bot.id, ownerUserId },
          {
            method: 'post',
            action,
            encType: 'application/json',
          },
        )
      }}
      title={t('team.bots.owner.changeConfirm.title', {
        name: bot.name ?? bot.email,
      })}
      description={t('team.bots.owner.changeConfirm.body')}
      action={t('team.bots.owner.changeConfirm.action')}
      pending={pending}
      pendingLabel={t('team.bots.owner.changeConfirm.pending')}
      result={
        <>
          <RecipientPicker
            labelKey="team.bots.owner.changeConfirm.pick"
            botUserId={bot.id}
            excludeUserId={
              bot.ownership.state === 'ownerless' ? '' : bot.ownership.owner.id
            }
            currentUser={currentUser}
            value={ownerUserId}
            onChange={setSelection}
            disabled={pending}
            allowNone={false}
          />
          <FetcherError fetcher={fetcher} />
        </>
      }
    />
  )
}

function BotRemoveProjectDialog({
  bot,
  project,
  onSuccess,
  onClose,
}: {
  bot: WorkspaceBotRow
  project: BotProjectRole
  onSuccess: () => void
  onClose: () => void
}) {
  const { t } = useT()
  const fetcher = useFetcher<BotActionResponse>()
  const pending = fetcher.state !== 'idle'
  const complete = !pending && fetcher.data?.ok
  useFetcherResult(fetcher, (data) => {
    if (data.ok) onClose()
  })
  return (
    <ConfirmActionDialog
      open
      returnFocusId={
        complete
          ? `bot-row-${bot.id}`
          : `bot-remove-project-${bot.id}-${project.id}`
      }
      fallbackFocusId="bots-heading"
      afterCloseFocus={complete ? onSuccess : undefined}
      awaitResult
      destructive
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        void fetcher.submit(
          {
            intent: 'remove-project',
            botUserId: bot.id,
            projectId: project.id,
          },
          {
            method: 'post',
            action: '/settings/bots',
            encType: 'application/json',
          },
        )
      }}
      title={t('team.bots.removeProjectConfirm.title', {
        name: bot.name ?? bot.email,
        project: project.name,
      })}
      description={t('team.bots.removeProjectConfirm.body')}
      action={t('team.bots.removeProjectConfirm.action')}
      pending={pending}
      pendingLabel={t('team.bots.removeProjectConfirm.pending')}
      result={<FetcherError fetcher={fetcher} />}
    />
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
  const [project, setProject] = useState<ProjectCandidateOption | null>(null)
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
              {t('team.bots.add.projectHint')}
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
            <fieldset disabled={pending} className="min-w-0">
              <Field>
                <FieldLabel id="bot-project-label">
                  {t('team.bots.add.projectLabel')}
                </FieldLabel>
                <ProjectCandidatePicker
                  id="bot-project"
                  ariaLabelledBy="bot-project-label"
                  purpose="bot-destination"
                  value={project}
                  onChange={setProject}
                />
              </Field>
            </fieldset>
            <FetcherError fetcher={fetcher} />
          </div>
          <DialogFooter>
            {(!name.trim() || !project) && (
              <TeamMutedParagraph id="bot-create-guidance">
                {t(
                  !name.trim()
                    ? 'team.bots.add.nameRequired'
                    : 'team.bots.add.projectRequired',
                )}
              </TeamMutedParagraph>
            )}
            <Button
              type="button"
              aria-describedby={
                !name.trim() || !project ? 'bot-create-guidance' : undefined
              }
              disabled={pending || !name.trim() || !project}
              onClick={() =>
                fetcher.submit(
                  {
                    intent: 'create',
                    name,
                    projectId: project?.id ?? '',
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
            setProject(null)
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
              {`printf '%s' "$TOKEN" | ${CLI_INVOCATION} profiles import-token --profile bot`}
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
