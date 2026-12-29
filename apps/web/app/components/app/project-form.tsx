import type { FieldMetadata, SubmissionResult } from '@conform-to/react/future'
import { PlusIcon } from '@phosphor-icons/react'
import { useCallback, useState, type Ref } from 'react'
import { Form, Link } from 'react-router'
import { ProjectScopeField } from '~/components/app/project-scope-field'
import {
  UpgradeRequestPanel,
  type UpgradeRequestView,
} from '~/components/app/upgrade-request-panel'
import { FormProblem } from '~/components/form/form-problem'
import { SubmitButton } from '~/components/form/submit-button'
import { Alert, AlertDescription } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'
import { DialogFooter } from '@artifactshare/ui/dialog'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { Textarea } from '@artifactshare/ui/textarea'
import { useCreateRequestKey } from '~/hooks/use-create-request-key'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { useForm } from '~/lib/forms'
import {
  PROJECT_DESCRIPTION_MAX,
  PROJECT_NAME_MAX,
  projectFormSchema,
} from '~/lib/project-form'
import type { ProjectSummary } from '~/modules/organize'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

const PROJECT_LIMIT_BILLING_DESTINATION =
  '/settings/billing?reason=project_limit'

type ProjectRefusal = {
  errorKey: TKey
  errorVars?: Record<string, string | number>
  upgrade_request?: UpgradeRequestView
}

export type ProjectFormActionResult =
  | { result: SubmissionResult<TKey[]> }
  | ProjectRefusal

const MODES = {
  create: {
    intent: 'create-project',
    submit: 'project.create',
    pending: 'project.creating',
  },
  edit: {
    intent: 'update-project',
    submit: 'project.save',
    pending: 'project.saving',
  },
} as const satisfies Record<
  string,
  { intent: string; submit: TKey; pending: TKey }
>

type Mode = (typeof MODES)[keyof typeof MODES]

export function ProjectForm({
  project,
  actionResult,
  saving,
  onCancel,
}: {
  project?: Pick<
    ProjectSummary,
    'name' | 'description' | 'baseVisibility' | 'workspaceDefaultRole'
  >
  actionResult: ProjectFormActionResult | null
  saving: boolean
  onCancel: () => void
}) {
  const [resultBeforeOpen] = useState(actionResult)
  const latest = actionResult === resultBeforeOpen ? null : actionResult
  const lastResult = latest && 'result' in latest ? latest.result : null
  const { form, fields } = useForm(projectFormSchema, {
    lastResult,
    defaultValue: {
      name: project?.name ?? '',
      description: project?.description ?? '',
    },
  })
  const submitLock = useSubmitLock(saving, actionResult)
  const requestKey = useCreateRequestKey()
  const mode = MODES[project ? 'edit' : 'create']
  const problem = useResultProblem(lastResult)
  const formError = problem.text
  return (
    <Form method="post" {...form.props} {...submitLock(form.props.onSubmit)}>
      <input type="hidden" name="intent" value={mode.intent} />
      {!project && requestKey ? (
        <input type="hidden" name="idempotencyKey" value={requestKey} />
      ) : null}
      <FieldGroup>
        <NameField field={fields.name} readOnly={saving} />
        {project ? (
          <DescriptionField
            id={fields.description.id}
            name={fields.description.name}
            defaultValue={fields.description.defaultValue}
            readOnly={saving}
          />
        ) : (
          <AddableDescriptionField
            id={fields.description.id}
            name={fields.description.name}
            readOnly={saving}
          />
        )}
        <ProjectScopeField
          defaultValue={project?.baseVisibility}
          workspaceDefaultRole={project?.workspaceDefaultRole}
          disabled={saving}
        />
        {latest && 'errorKey' in latest ? (
          <ProjectRefusalNotice refusal={latest} />
        ) : null}
        {formError ? (
          <FormProblem ref={problem.messageRef} id={form.errorId}>
            {formError}
          </FormProblem>
        ) : null}
        <ProjectFormFooter
          mode={mode}
          saving={saving}
          problemId={formError ? form.errorId : undefined}
          submitRef={problem.targetRef}
          announcement={problem.announcement}
          onCancel={onCancel}
        />
      </FieldGroup>
    </Form>
  )
}

function NameField({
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
      <FieldLabel htmlFor={field.id}>{t('project.name')}</FieldLabel>
      <Input
        id={field.id}
        name={field.name}
        defaultValue={field.defaultValue}
        required
        readOnly={readOnly}
        maxLength={PROJECT_NAME_MAX}
        aria-invalid={field.ariaInvalid}
        aria-describedby={field.ariaDescribedBy}
      />
      {error ? (
        <FieldError id={field.errorId} announce={false}>
          {t(error)}
        </FieldError>
      ) : null}
    </Field>
  )
}

function ProjectFormFooter({
  mode,
  saving,
  problemId,
  submitRef,
  announcement,
  onCancel,
}: {
  mode: Mode
  saving: boolean
  problemId: string | undefined
  submitRef: (node: HTMLButtonElement | null) => void
  announcement: string | null
  onCancel: () => void
}) {
  const { t } = useT()
  return (
    <DialogFooter>
      <Button
        type="button"
        variant="outline"
        aria-disabled={saving || undefined}
        className={`${lockedClassName} max-sm:min-h-11`}
        onClick={() => {
          if (!saving) onCancel()
        }}
      >
        {t('project.cancel')}
      </Button>
      <SubmitButton
        ref={submitRef}
        announcement={announcement}
        label={t(mode.submit)}
        pendingLabel={t(mode.pending)}
        pending={saving}
        aria-describedby={problemId}
        className="max-sm:min-h-11"
      />
    </DialogFooter>
  )
}

function DescriptionField({
  id,
  name,
  defaultValue,
  readOnly,
  textareaRef,
}: {
  id: string
  name: string
  defaultValue: string
  readOnly: boolean
  textareaRef?: Ref<HTMLTextAreaElement>
}) {
  const { t } = useT()
  return (
    <Field>
      <FieldLabel htmlFor={id}>{t('project.description')}</FieldLabel>
      <Textarea
        id={id}
        ref={textareaRef}
        name={name}
        rows={4}
        maxLength={PROJECT_DESCRIPTION_MAX}
        readOnly={readOnly}
        defaultValue={defaultValue}
      />
    </Field>
  )
}

function AddableDescriptionField({
  id,
  name,
  readOnly,
}: {
  id: string
  name: string
  readOnly: boolean
}) {
  const { t } = useT()
  const [added, setAdded] = useState(false)
  const focusWhenAdded = useCallback(
    (node: HTMLTextAreaElement | null) => node?.focus(),
    [],
  )
  if (added)
    return (
      <DescriptionField
        id={id}
        name={name}
        defaultValue=""
        readOnly={readOnly}
        textareaRef={focusWhenAdded}
      />
    )
  return (
    <div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setAdded(true)}
      >
        <PlusIcon aria-hidden="true" />
        {t('project.addDescription')}
      </Button>
    </div>
  )
}

function ProjectRefusalNotice({ refusal }: { refusal: ProjectRefusal }) {
  const { t } = useT()
  const message = t(refusal.errorKey, refusal.errorVars)
  if (refusal.upgrade_request)
    return (
      <UpgradeRequestPanel
        request={refusal.upgrade_request}
        existingErrorLine={message}
      />
    )
  return (
    <Alert variant="destructive">
      <AlertDescription>
        {message}
        {refusal.errorKey === 'project.errorProjectLimitReached' ? (
          <>
            {' '}
            <Link to={PROJECT_LIMIT_BILLING_DESTINATION} className="underline">
              {t('project.errorProjectLimitBillingLink')}
            </Link>
          </>
        ) : null}
      </AlertDescription>
    </Alert>
  )
}
