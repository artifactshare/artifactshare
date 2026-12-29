import {
  CLI_INVOCATION,
  REFRESH_CREDENTIAL_TTL_DAYS,
} from '@artifactshare/contract'
import { useSettingsEntryChangeIgnoringReplace } from '~/hooks/use-settings-entry-change-ignoring-replace'
import {
  BaseControl,
  useControl,
  type FieldMetadata,
  type FormMetadata,
} from '@conform-to/react/future'
import { useRef, useState, type ReactNode } from 'react'
import { useFetcher } from 'react-router'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { ConfirmActionDialog } from './confirm-action-dialog'
import { RecipientPicker } from './recipient-picker'
import { TeamActions } from './team-actions'
import { TeamMuted, TeamMutedParagraph } from '~/components/form/team-muted'
import { SettingsSection } from '~/components/form/settings-section'
import { TableEmptyRow } from '~/components/form/table-empty-row'
import { Badge } from '@artifactshare/ui/badge'
import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@artifactshare/ui/field'
import { FormProblem } from '~/components/form/form-problem'
import { SubmitButton } from '~/components/form/submit-button'
import { Input } from '@artifactshare/ui/input'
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
} from '@artifactshare/ui/table'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { useCreateRequestKey } from '~/hooks/use-create-request-key'
import { useFetcherResult } from '~/hooks/use-fetcher-result'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import { writeClipboardText } from '~/lib/clipboard'
import { BOT_UNUSED_NOTICE_DAYS } from '~/lib/bot-inventory'
import { botCreateFormSchema, type BotCreateReply } from '~/lib/bot-form'
import { useForm } from '~/lib/forms'
import type { Locale, TKey } from '~/i18n/messages'
import type { ProjectShareRole } from '~/lib/shareable-types'
import type { BotProjectRole, WorkspaceBotRow } from '~/modules/membership'
import { BotRowMenu } from './bot-row-menu'
import { useSettingsFormResult } from '../+lib/settings-form-result'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

type BotActionResponse = {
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

function botErrorKey(code: string): TKey {
  return ERROR_KEYS[code] ?? 'team.bots.error.generic'
}

const CREATE_BOT_OPENER_ID = 'bot-create-open'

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
  const [removeTarget, setRemoveTarget] = useState<{
    bot: WorkspaceBotRow
    project: BotProjectRole
  } | null>(null)
  const [stopTarget, setStopTarget] = useState<WorkspaceBotRow | null>(null)
  const [cancelTarget, setCancelTarget] = useState<WorkspaceBotRow | null>(null)
  const [reissueTarget, setReissueTarget] = useState<ExistingBot | null>(null)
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
          <NoticeBanner kind="success" announce={false}>
            {notice.text}
          </NoticeBanner>
        ) : null}
      </div>
      {canCreate ? (
        <BotCreateEntry
          onOpen={() => setNotice(null)}
          onCreated={(name) =>
            setNotice({
              intent: 'create',
              text: t('team.bots.add.success', { name }),
            })
          }
          onReissue={setReissueTarget}
        />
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
  bot: ExistingBot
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

function FetcherError({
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
    botErrorKey(code)
  return <NoticeBanner kind="error">{t(key)}</NoticeBanner>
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

export function useBotCreate() {
  const fetcher = useFetcher<BotCreateReply>()
  const pending = fetcher.state !== 'idle'
  return { fetcher, pending, ...useSettingsFormResult(fetcher.data, pending) }
}

export type ExistingBot = Pick<WorkspaceBotRow, 'id' | 'name' | 'email'>

export function BotCreateDialog({
  create,
  action,
  form,
  name,
  description,
  returnFocusId,
  onCreated,
  onReissue,
  onClose,
  children,
}: {
  create: ReturnType<typeof useBotCreate>
  action: string
  form: FormMetadata<TKey[]>
  name: FieldMetadata<string, TKey[]>
  description: string
  returnFocusId: string
  onCreated: (name: string) => void
  onReissue: (bot: ExistingBot) => void
  onClose: () => void
  children: ReactNode
}) {
  const { t } = useT()
  const { fetcher, pending, outcome, formProps } = create
  const created = outcome?.ok && outcome.code === 'ok' ? outcome : null
  const existing =
    outcome?.ok && outcome.code === 'already-created' ? outcome : null
  const requestKey = useCreateRequestKey()
  const problem = useResultProblem(create.lastResult)
  const formError = problem.text
  const returnFocus = (event: Event) => {
    event.preventDefault()
    document.getElementById(returnFocusId)?.focus()
  }
  return (
    <>
      <Dialog
        open={!created && !existing}
        onOpenChange={(open) => {
          if (!open && !pending) onClose()
        }}
      >
        <DialogContent
          closeLabel={t('common.close')}
          className="max-h-dvh overflow-y-auto"
          closeDisabled={pending}
          onCloseAutoFocus={(event) =>
            created || existing ? event.preventDefault() : returnFocus(event)
          }
        >
          <DialogHeader>
            <DialogTitle>{t('team.bots.add.title')}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <fetcher.Form
            method="post"
            action={action}
            {...formProps(form.props)}
          >
            <input type="hidden" name="intent" value="create" />
            {requestKey ? (
              <input type="hidden" name="idempotencyKey" value={requestKey} />
            ) : null}
            <FieldGroup>
              <BotNameField field={name} readOnly={pending} />
              {children}
              {outcome && !outcome.ok ? (
                <NoticeBanner kind="error">
                  {t(botErrorKey(outcome.code))}
                </NoticeBanner>
              ) : null}
              {formError ? (
                <FormProblem ref={problem.messageRef} id={form.errorId}>
                  {formError}
                </FormProblem>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  aria-disabled={pending || undefined}
                  className={`${lockedClassName} max-sm:min-h-11`}
                  onClick={() => {
                    if (!pending) onClose()
                  }}
                >
                  {t('confirm.cancel')}
                </Button>
                <SubmitButton
                  ref={problem.targetRef}
                  announcement={problem.announcement}
                  label={t('team.bots.add.submit')}
                  pendingLabel={t('team.bots.add.creating')}
                  pending={pending}
                  aria-describedby={formError ? form.errorId : undefined}
                  className="max-sm:min-h-11"
                />
              </DialogFooter>
            </FieldGroup>
          </fetcher.Form>
        </DialogContent>
      </Dialog>
      {created ? (
        <BotTokenDialog
          token={created.token}
          onClose={onClose}
          onCloseAutoFocus={(event) => {
            returnFocus(event)
            onCreated(created.name)
          }}
        />
      ) : null}
      {existing ? (
        <BotExistingDialog
          name={existing.name}
          projects={existing.projects}
          onClose={onClose}
          onCloseAutoFocus={returnFocus}
          onReissue={() =>
            onReissue({
              id: existing.botUserId,
              name: existing.name,
              email: existing.email,
            })
          }
        />
      ) : null}
    </>
  )
}

const PROJECT_LISTS = {
  en: new Intl.ListFormat('en'),
  ja: new Intl.ListFormat('ja'),
} satisfies Record<Locale, Intl.ListFormat>

function BotExistingDialog({
  name,
  projects,
  onClose,
  onCloseAutoFocus,
  onReissue,
}: {
  name: string
  projects: { name: string; role: ProjectShareRole }[]
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  onReissue: () => void
}) {
  const { t, locale } = useT()
  const roleLabel = useRoleLabel()
  const handedOff = useRef(false)
  const where = PROJECT_LISTS[locale].format(
    projects.map((project) =>
      t('team.bots.add.existing.project', {
        project: project.name,
        role: roleLabel(project.role),
      }),
    ),
  )
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        closeLabel={t('common.close')}
        className="max-h-dvh overflow-y-auto"
        onCloseAutoFocus={(event) =>
          handedOff.current ? event.preventDefault() : onCloseAutoFocus(event)
        }
      >
        <DialogHeader>
          <DialogTitle>
            {t('team.bots.add.existing.title', { name })}
          </DialogTitle>
          <DialogDescription>
            {projects.length > 0
              ? t('team.bots.add.existing.bodyIn', { projects: where })
              : t('team.bots.add.existing.body')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="max-sm:min-h-11"
            onClick={onClose}
          >
            {t('common.close')}
          </Button>
          <Button
            type="button"
            className="max-sm:min-h-11"
            onClick={() => {
              handedOff.current = true
              onReissue()
            }}
          >
            {t('team.bots.reissue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function BotNameField({
  field,
  readOnly,
}: {
  field: FieldMetadata<string, TKey[]>
  readOnly: boolean
}) {
  const { t } = useT()
  const error = field.errors?.[0]
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={field.id}>{t('team.bots.add.nameLabel')}</FieldLabel>
      <Input
        id={field.id}
        name={field.name}
        defaultValue={field.defaultValue}
        required
        autoComplete="off"
        readOnly={readOnly}
        aria-invalid={field.ariaInvalid}
        aria-describedby={
          error
            ? `${field.errorId} ${field.descriptionId}`
            : field.descriptionId
        }
      />
      <FieldDescription id={field.descriptionId}>
        {t('team.bots.add.nameHint')}
      </FieldDescription>
      {error ? (
        <FieldError id={field.errorId} announce={false}>
          {t(error)}
        </FieldError>
      ) : null}
    </Field>
  )
}

function BotCreateEntry({
  onOpen,
  onCreated,
  onReissue,
}: {
  onOpen: () => void
  onCreated: (name: string) => void
  onReissue: (bot: ExistingBot) => void
}) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  return (
    <div className="flex justify-end">
      <Button
        id={CREATE_BOT_OPENER_ID}
        type="button"
        size="sm"
        onClick={() => {
          onOpen()
          setOpen(true)
        }}
      >
        {t('team.bots.add')}
      </Button>
      {open ? (
        <WorkspaceBotCreateDialog
          onCreated={onCreated}
          onReissue={(bot) => {
            setOpen(false)
            onReissue(bot)
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  )
}

function WorkspaceBotCreateDialog({
  onCreated,
  onReissue,
  onClose,
}: {
  onCreated: (name: string) => void
  onReissue: (bot: ExistingBot) => void
  onClose: () => void
}) {
  const { t } = useT()
  const create = useBotCreate()
  const { form, fields } = useForm(botCreateFormSchema, {
    lastResult: create.lastResult,
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
  })
  return (
    <BotCreateDialog
      create={create}
      action="/settings/bots"
      form={form}
      name={fields.name}
      description={t('team.bots.add.projectHint')}
      returnFocusId={CREATE_BOT_OPENER_ID}
      onCreated={onCreated}
      onReissue={onReissue}
      onClose={onClose}
    >
      <BotProjectField field={fields.projectId} pending={create.pending} />
    </BotCreateDialog>
  )
}

function BotProjectField({
  field,
  pending,
}: {
  field: FieldMetadata<string, TKey[]>
  pending: boolean
}) {
  const { t } = useT()
  const [project, setProject] = useState<ProjectCandidateOption | null>(null)
  const control = useControl<string>({
    defaultValue: '',
    onFocus: () => document.getElementById('bot-project')?.focus(),
  })
  const error = field.errors?.[0]
  return (
    <Field data-invalid={error ? true : undefined} className="min-w-0">
      <BaseControl name={field.name} defaultValue="" ref={control.register} />
      <FieldLabel id="bot-project-label">
        {t('team.bots.add.projectLabel')}
      </FieldLabel>
      <ProjectCandidatePicker
        id="bot-project"
        ariaLabelledBy="bot-project-label"
        ariaDescribedBy={field.ariaDescribedBy}
        invalid={Boolean(error)}
        disabled={pending}
        purpose="bot-destination"
        value={project}
        onChange={(next) => {
          setProject(next)
          control.change(next?.id ?? '')
        }}
      />
      {error ? (
        <FieldError id={field.errorId} announce={false}>
          {t(error)}
        </FieldError>
      ) : null}
    </Field>
  )
}

function BotTokenDialog({
  token,
  onCloseAutoFocus,
  onClose,
}: {
  onCloseAutoFocus?: (event: Event) => void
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
        closeLabel={t('common.close')}
        className="max-h-dvh overflow-y-auto"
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
