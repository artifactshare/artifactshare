import type { FieldMetadata } from '@conform-to/react/future'
import { Inline } from '~/components/layout/inline'
import { Field, FieldError, FieldLabel } from '@artifactshare/ui/field'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { projectBotCreateFormSchema } from '~/lib/bot-form'
import { useForm } from '~/lib/forms'
import {
  BotCreateDialog,
  useBotCreate,
  type ExistingBot,
} from '../settings/+components/bot-section'

export function ProjectBotCreateDialog({
  projectId,
  projectName,
  returnFocusId,
  onCreated,
  onReissue,
  onClose,
}: {
  projectId: string
  projectName: string
  returnFocusId: string
  onCreated: () => void
  onReissue: (bot: ExistingBot) => void
  onClose: () => void
}) {
  const { t } = useT()
  const create = useBotCreate()
  const { form, fields } = useForm(projectBotCreateFormSchema, {
    lastResult: create.lastResult,
    defaultValue: { role: 'contributor' },
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
  })
  return (
    <BotCreateDialog
      create={create}
      action={`/projects/${projectId}/bots`}
      form={form}
      name={fields.name}
      description={t('projectShareDefaults.bot.createHint', {
        project: projectName,
      })}
      returnFocusId={returnFocusId}
      onCreated={onCreated}
      onReissue={onReissue}
      onClose={onClose}
    >
      <BotRoleField field={fields.role} disabled={create.pending} />
    </BotCreateDialog>
  )
}

function BotRoleField({
  field,
  disabled,
}: {
  field: FieldMetadata<string, TKey[]>
  disabled: boolean
}) {
  const { t } = useT()
  const error = field.errors?.[0]
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel id="project-bot-role-label">
        {t('project.bots.role')}
      </FieldLabel>
      <RadioGroup
        name={field.name}
        defaultValue={field.defaultValue}
        disabled={disabled}
        aria-labelledby="project-bot-role-label"
        aria-invalid={field.ariaInvalid}
        aria-describedby={field.ariaDescribedBy}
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
      {error ? (
        <FieldError id={field.errorId} announce={false}>
          {t(error)}
        </FieldError>
      ) : null}
    </Field>
  )
}
