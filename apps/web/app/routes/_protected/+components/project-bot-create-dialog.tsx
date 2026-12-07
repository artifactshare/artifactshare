import { useState } from 'react'
import { useFetcher } from 'react-router'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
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
import {
  BotTokenDialog,
  FetcherError,
  type BotActionResponse,
} from '../settings/+components/bot-section'

type BotRole = 'contributor' | 'viewer'

export function ProjectBotCreateDialog({
  projectId,
  projectName,
  onCreated,
  onClose,
}: {
  projectId: string
  projectName: string
  onCreated: () => void
  onClose: () => void
}) {
  const { t } = useT()
  const create = useFetcher<BotActionResponse>()
  const [name, setName] = useState('')
  const [role, setRole] = useState<BotRole>('contributor')
  const pending = create.state !== 'idle'
  const token = create.state === 'idle' ? create.data?.token : undefined

  if (token)
    return (
      <BotTokenDialog
        token={token}
        onClose={() => {
          onCreated()
          onClose()
        }}
      />
    )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <DialogContent className="max-h-dvh overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('team.bots.add.title')}</DialogTitle>
          <DialogDescription>
            {t('projectShareDefaults.bot.createHint', { project: projectName })}
          </DialogDescription>
        </DialogHeader>
        <Stack gap="3" asChild>
          <fieldset disabled={pending} className="min-w-0">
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
                onValueChange={(value) => setRole(value as BotRole)}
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
            <FetcherError fetcher={create} />
          </fieldset>
        </Stack>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onClose}
          >
            {t('visibilityDialog.cancel')}
          </Button>
          <Button
            type="button"
            disabled={pending || !name.trim()}
            onClick={() =>
              create.submit(
                { intent: 'create', name, role },
                {
                  method: 'post',
                  action: `/projects/${projectId}/bots`,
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
  )
}
