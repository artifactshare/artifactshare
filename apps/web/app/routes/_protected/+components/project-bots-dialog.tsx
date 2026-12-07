import { useState } from 'react'
import { useFetcher } from 'react-router'
import { useRoleLabel } from '~/components/app/project-audience-roles'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { TeamMuted, TeamMutedParagraph } from '~/components/form/team-muted'
import { settingsSubheadingClassName } from '~/components/form/settings-text-styles'
import { Button } from '~/components/ui/button'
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
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import type { WorkspaceBotRow } from '~/modules/membership'
import {
  BotActionDialog,
  BotChangeOwnerDialog,
  BotStatusBadge,
  BotTokenDialog,
  FetcherError,
  botStatus,
  type BotActionResponse,
} from '../settings/+components/bot-section'
import {
  BotRowMenu,
  type BotMenuAction,
} from '../settings/+components/bot-row-menu'

export type ProjectBots = { list: WorkspaceBotRow[]; canCreate: boolean }

const ERROR_OVERRIDES: Record<string, TKey> = {
  forbidden: 'project.bots.error.forbidden',
}

type Role = 'contributor' | 'viewer'

type Target = {
  bot: WorkspaceBotRow
  intent: 'stop' | 'reissue' | 'remove-project' | 'transfer-owner'
}

export function ProjectBotsDialog({
  open,
  onOpenChange,
  projectId,
  projectName,
  currentUser,
  bots,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  projectName: string
  currentUser: { id: string; name: string | null; email: string }
  bots: ProjectBots | null
}) {
  if (!open || !bots) return null
  return (
    <ProjectBotsDialogContent
      onOpenChange={onOpenChange}
      projectId={projectId}
      projectName={projectName}
      currentUser={currentUser}
      bots={bots}
    />
  )
}

function ProjectBotsDialogContent({
  onOpenChange,
  projectId,
  projectName,
  currentUser,
  bots,
}: {
  onOpenChange: (open: boolean) => void
  projectId: string
  projectName: string
  currentUser: { id: string; name: string | null; email: string }
  bots: ProjectBots
}) {
  const { t } = useT()
  const roleLabel = useRoleLabel()
  const action = `/projects/${projectId}/bots`
  const create = useFetcher<BotActionResponse>()
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('contributor')
  const [dismissedToken, setDismissedToken] = useState<string | null>(null)
  const [target, setTarget] = useState<Target | null>(null)
  const pending = create.state !== 'idle'
  const token =
    create.state === 'idle' &&
    create.data?.token &&
    create.data.token !== dismissedToken
      ? create.data.token
      : null

  return (
    <>
      <Dialog
        open={!target && !token}
        onOpenChange={(value) => !pending && onOpenChange(value)}
      >
        <DialogContent className="max-h-dvh overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('project.bots.title')}</DialogTitle>
            <DialogDescription>
              {t('project.bots.description')}
            </DialogDescription>
          </DialogHeader>
          {bots.list.length === 0 ? (
            <TeamMutedParagraph>{t('project.bots.empty')}</TeamMutedParagraph>
          ) : (
            <Stack gap="3" asChild>
              <ul>
                {bots.list.map((bot) => (
                  <ProjectBotRow
                    key={bot.id}
                    bot={bot}
                    projectId={projectId}
                    roleLabel={roleLabel}
                    onTarget={setTarget}
                  />
                ))}
              </ul>
            </Stack>
          )}
          {bots.canCreate ? (
            <Stack gap="3" asChild>
              <fieldset disabled={pending} className="min-w-0 border-t pt-4">
                <legend className={settingsSubheadingClassName}>
                  {t('team.bots.add.title')}
                </legend>
                <Field>
                  <FieldLabel htmlFor="project-bot-name">
                    {t('team.bots.add.nameLabel')}
                  </FieldLabel>
                  <Input
                    id="project-bot-name"
                    value={name}
                    maxLength={30}
                    onChange={(event) => setName(event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel id="project-bot-role-label">
                    {t('project.bots.role')}
                  </FieldLabel>
                  <RadioGroup
                    aria-labelledby="project-bot-role-label"
                    value={role}
                    onValueChange={(value) => setRole(value as Role)}
                  >
                    {(['contributor', 'viewer'] as const).map((option) => (
                      <Inline gap="2" align="center" key={option} asChild>
                        <label className="text-sm">
                          <RadioGroupItem value={option} />
                          {t(`projectShareDefaults.role.${option}`)}
                        </label>
                      </Inline>
                    ))}
                  </RadioGroup>
                </Field>
                <FetcherError fetcher={create} overrides={ERROR_OVERRIDES} />
              </fieldset>
            </Stack>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              {t('team.bots.close')}
            </Button>
            {bots.canCreate ? (
              <Button
                type="button"
                disabled={pending || !name.trim()}
                onClick={() =>
                  create.submit(
                    { intent: 'create', name, role },
                    { method: 'post', action, encType: 'application/json' },
                  )
                }
              >
                {t('team.bots.add.submit')}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {token ? (
        <BotTokenDialog
          token={token}
          onClose={() => {
            setDismissedToken(token)
            setName('')
            setRole('contributor')
          }}
        />
      ) : null}
      {target?.intent === 'transfer-owner' ? (
        <BotChangeOwnerDialog
          key={`transfer-owner-${target.bot.id}`}
          bot={target.bot}
          currentUser={currentUser}
          action={action}
          triggerId={`project-bot-menu-${target.bot.id}`}
          onSuccess={() => setTarget(null)}
          onClose={() => setTarget(null)}
        />
      ) : null}
      {target && target.intent !== 'transfer-owner' ? (
        <BotActionDialog
          key={`${target.intent}-${target.bot.id}`}
          bot={target.bot}
          intent={target.intent}
          vars={{ project: projectName }}
          action={action}
          triggerId={`project-bot-menu-${target.bot.id}`}
          errorOverrides={ERROR_OVERRIDES}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </>
  )
}

function ProjectBotRow({
  bot,
  projectId,
  roleLabel,
  onTarget,
}: {
  bot: WorkspaceBotRow
  projectId: string
  roleLabel: ReturnType<typeof useRoleLabel>
  onTarget: (target: Target) => void
}) {
  const { t } = useT()
  const status = botStatus(bot)
  const name = bot.name ?? bot.email
  const owner =
    bot.ownership.state === 'ownerless'
      ? t('team.bots.owner.none')
      : (bot.ownership.owner.name ?? bot.ownership.owner.email)
  const here =
    bot.projectRoles.find((project) => project.id === projectId)?.role ??
    'contributor'
  const actions: BotMenuAction[] = []
  if (bot.viewerCanControl && status !== 'stopped')
    actions.push({
      key: 'reissue',
      label: 'team.bots.reissue',
      onSelect: () => onTarget({ bot, intent: 'reissue' }),
    })
  if (bot.viewerCanControl)
    actions.push({
      key: 'transfer-owner',
      label: 'team.bots.owner.change',
      onSelect: () => onTarget({ bot, intent: 'transfer-owner' }),
    })
  if (status !== 'stopped')
    actions.push({
      key: 'remove-project',
      label: 'team.bots.removeProject',
      destructive: true,
      onSelect: () => onTarget({ bot, intent: 'remove-project' }),
    })
  if (bot.viewerCanControl && status !== 'stopped')
    actions.push({
      key: 'stop',
      label: 'team.bots.stop',
      destructive: true,
      onSelect: () => onTarget({ bot, intent: 'stop' }),
    })

  return (
    <Inline gap="2" align="start" justify="between" asChild>
      <li data-testid="project-bot" className="min-w-0">
        <Stack gap="0.5" className="min-w-0">
          <Inline gap="2" align="center" className="min-w-0">
            <span className="truncate" title={name}>
              {bot.name}
            </span>
            <BotStatusBadge status={status} />
          </Inline>
          <TeamMuted>
            {roleLabel(here)}
            {` · ${t('team.bots.owner')}: ${owner}`}
          </TeamMuted>
        </Stack>
        <BotRowMenu
          name={name}
          triggerId={`project-bot-menu-${bot.id}`}
          actions={actions}
        />
      </li>
    </Inline>
  )
}
