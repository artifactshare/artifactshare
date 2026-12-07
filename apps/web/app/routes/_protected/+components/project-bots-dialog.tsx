import { useState } from 'react'
import { useFetcher } from 'react-router'
import { useRoleLabel } from '~/components/app/project-audience-roles'
import { BotBadge } from '~/components/app/user-kind-badge'
import { TeamMuted, TeamMutedParagraph } from '~/components/form/team-muted'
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
  BotStatusBadge,
  BotTokenDialog,
  FetcherError,
  botStatus,
  type BotActionResponse,
} from '../settings/+components/bot-section'

export type ProjectBots = { list: WorkspaceBotRow[]; canCreate: boolean }

const ERROR_OVERRIDES: Record<string, TKey> = {
  forbidden: 'project.bots.error.forbidden',
}

type Role = 'contributor' | 'viewer'

export function ProjectBotsDialog({
  open,
  onOpenChange,
  projectId,
  projectName,
  bots,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  projectName: string
  bots: ProjectBots | null
}) {
  if (!open || !bots) return null
  return (
    <ProjectBotsDialogContent
      onOpenChange={onOpenChange}
      projectId={projectId}
      projectName={projectName}
      bots={bots}
    />
  )
}

function ProjectBotsDialogContent({
  onOpenChange,
  projectId,
  projectName,
  bots,
}: {
  onOpenChange: (open: boolean) => void
  projectId: string
  projectName: string
  bots: ProjectBots
}) {
  const { t } = useT()
  const roleLabel = useRoleLabel()
  const action = `/projects/${projectId}/bots`
  const create = useFetcher<BotActionResponse>()
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('contributor')
  const [dismissedToken, setDismissedToken] = useState<string | null>(null)
  const [target, setTarget] = useState<{
    bot: WorkspaceBotRow
    intent: 'stop' | 'reissue' | 'remove-project'
  } | null>(null)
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
            <ul className="flex flex-col gap-[var(--spacing-3)]">
              {bots.list.map((bot) => {
                const status = botStatus(bot)
                return (
                  <li
                    key={bot.id}
                    data-testid="project-bot"
                    className="flex flex-wrap items-center justify-between gap-[var(--spacing-2)]"
                  >
                    <div className="flex min-w-0 flex-col gap-[var(--spacing-1)]">
                      <span className="flex flex-wrap items-center gap-[var(--spacing-2)]">
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {bot.name}
                        </span>
                        <BotBadge />
                        <BotStatusBadge status={status} />
                      </span>
                      <TeamMuted>
                        {roleLabel(
                          bot.projectRoles.find(
                            (project) => project.id === projectId,
                          )?.role ?? 'contributor',
                        )}
                      </TeamMuted>
                    </div>
                    {status !== 'stopped' ? (
                      <div className="flex flex-wrap gap-[var(--spacing-2)]">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="project-bot-remove"
                          aria-label={t('team.bots.removeProjectLabel', {
                            name: bot.name ?? bot.email,
                            project: projectName,
                          })}
                          onClick={() =>
                            setTarget({ bot, intent: 'remove-project' })
                          }
                        >
                          {t('team.bots.removeProject')}
                        </Button>
                        {bot.viewerCanControl ? (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setTarget({ bot, intent: 'reissue' })
                              }
                            >
                              {t('team.bots.reissue')}
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              onClick={() => setTarget({ bot, intent: 'stop' })}
                            >
                              {t('team.bots.stop')}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
          {bots.canCreate ? (
            <fieldset
              disabled={pending}
              className="flex min-w-0 flex-col gap-[var(--spacing-3)] border-t pt-[var(--spacing-4)]"
            >
              <legend className="sr-only">{t('team.bots.add.title')}</legend>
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
                    <label
                      key={option}
                      className="flex items-center gap-[var(--spacing-2)] text-sm"
                    >
                      <RadioGroupItem value={option} />
                      {t(`projectShareDefaults.role.${option}`)}
                    </label>
                  ))}
                </RadioGroup>
              </Field>
              <FetcherError fetcher={create} overrides={ERROR_OVERRIDES} />
            </fieldset>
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
      {target ? (
        <BotActionDialog
          key={`${target.intent}-${target.bot.id}`}
          bot={target.bot}
          intent={target.intent}
          vars={{ project: projectName }}
          action={action}
          errorOverrides={ERROR_OVERRIDES}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </>
  )
}
