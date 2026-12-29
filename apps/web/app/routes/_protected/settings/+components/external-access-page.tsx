import {
  BaseControl,
  isDirty,
  useControl,
  useFormData,
  type FieldMetadata,
  type Fieldset,
} from '@conform-to/react/future'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- a No limit box enables its days field before Conform reads the form on the box's input event
import { flushSync } from 'react-dom'
import type { z } from 'zod'
import {
  useActionData,
  useFetcher,
  useLocation,
  useOutletContext,
} from 'react-router'
import type { clientAction } from '../_content/external-access'
import type { SettingsLayoutContext } from '../_layout'
import { useSettingsFormResult } from '../+lib/settings-form-result'
import { ConfirmActionDialog } from './confirm-action-dialog'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { SavedStatus, StatusBanner, settingsNotice } from './settings-banner'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import { FormProblem } from '~/components/form/form-problem'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { SettingsSubsection } from '~/components/form/settings-subsection'
import { SubmitButton } from '~/components/form/submit-button'
import { TeamMutedParagraph } from '~/components/form/team-muted'
import { Stack } from '~/components/layout/stack'
import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { FieldError } from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import type { BillingPlan } from '~/lib/billing-prices'
import {
  EXPIRY_DAYS_BOUNDS,
  externalAccessFormSchema,
  restoredExpiryDays,
} from '~/lib/external-access-form'
import { useForm } from '~/lib/forms'
import type { WorkspaceLinkPolicy } from '~/lib/link-sharing-policy'
import { isPlanInTier, planTier } from '~/lib/plan-tier'
import { cn } from '@artifactshare/ui/utils'
import { describedBy } from '~/lib/described-by'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

export interface ExternalAccessLoaderData {
  policy: WorkspaceLinkPolicy
}

const FORM_ID = 'external-access'
const SAVE_ID = 'save-external-access'
const CHECKED = 'true'
const UPDATE_INTENT = 'update-external-access'
const RESUME_INTENT = 'resume-link-sharing'
const RESUME_FORM_ID = 'resume-link-sharing-form'

type PolicyResult = NonNullable<
  ReturnType<typeof useFetcher<typeof clientAction>>['data']
>
type PolicyPreview = Extract<PolicyResult, { code: 'preview' }>
type PolicyDraft = PolicyPreview['draft']
type FormValues = Record<string, string | string[]>
type TypedDays = { defaultDays: string; maxDays: string }

export default function ExternalAccessPage({
  loaderData,
}: {
  loaderData: ExternalAccessLoaderData
}) {
  const location = useLocation()
  return <ExternalAccessForm key={location.key} policy={loaderData.policy} />
}

function resultOf(result: PolicyResult | undefined, resume: boolean) {
  return result && (result.intent === RESUME_INTENT) === resume
    ? result
    : undefined
}

function focusNode(node: HTMLElement | null) {
  node?.focus()
}

function isPreview(result: PolicyResult | undefined): result is PolicyPreview {
  return result !== undefined && 'code' in result && result.code === 'preview'
}

function draftOf(result: PolicyResult | undefined) {
  return result && 'draft' in result ? result.draft : undefined
}

function nativeValuesOf(result: PolicyResult | undefined) {
  if (result && 'result' in result)
    return result.result.submission.payload as FormValues
  const draft = draftOf(result)
  return draft && submittedValues(draft)
}

function submittedValues(draft: PolicyDraft): FormValues {
  return {
    ...(draft.linkSharingEnabled !== undefined && {
      linkSharingEnabled: draft.linkSharingEnabled
        ? ['false', CHECKED]
        : 'false',
    }),
    ...(draft.defaultUnlimited
      ? { defaultUnlimited: CHECKED }
      : { defaultDays: draft.defaultDays }),
    ...(draft.maxUnlimited
      ? { maxUnlimited: CHECKED }
      : { maxDays: draft.maxDays }),
  }
}

function policyDraft(
  policy: WorkspaceLinkPolicy,
  canEditSwitches: boolean,
): PolicyDraft {
  return {
    ...(canEditSwitches && { linkSharingEnabled: policy.linkSharingEnabled }),
    defaultDays: String(policy.linkExpiryDefaultDays ?? ''),
    maxDays: String(policy.linkExpiryMaxDays ?? ''),
    defaultUnlimited: policy.linkExpiryDefaultDays === null,
    maxUnlimited: policy.linkExpiryMaxDays === null,
  }
}

function shownValues(draft: PolicyDraft, typed: TypedDays): FormValues {
  return {
    ...submittedValues(draft),
    defaultDays: draft.defaultDays || typed.defaultDays,
    maxDays: draft.maxDays || typed.maxDays,
  }
}

function confirmationForm(preview: PolicyPreview) {
  const form = new FormData()
  form.set('intent', UPDATE_INTENT)
  for (const [name, value] of Object.entries(submittedValues(preview.draft)))
    for (const item of [value].flat()) form.append(name, item)
  if (preview.resume) form.set('resume', preview.resume)
  form.set('confirmedPreviousMaximum', String(preview.previousMaximumDays))
  form.set('confirmedMaximum', String(preview.maximumDays))
  return form
}

function changedFrom(baseline: FormValues) {
  return (values: URLSearchParams | FormValues) =>
    isDirty(values, {
      defaultValue: baseline,
      skipEntry: (name) => name === 'intent',
    }) ?? false
}

function useResumeSubmission() {
  const fetcher = useFetcher<typeof clientAction>()
  const nativeResult = useActionData<typeof clientAction>()
  const latest = fetcher.data ?? resultOf(nativeResult, true)
  const pending = fetcher.state !== 'idle'
  const submitLock = useSubmitLock(pending, fetcher.data)
  const outcome = !pending && latest && 'ok' in latest ? latest : undefined
  return {
    fetcher,
    pending,
    resumed: outcome?.ok === true,
    failure: outcome && !outcome.ok ? outcome.code : null,
    formProps: submitLock(() => {}),
  }
}

type ResumeSubmission = ReturnType<typeof useResumeSubmission>

function isSubmitting(fetcher: { state: string; data?: PolicyResult }) {
  return (
    fetcher.state === 'submitting' ||
    (fetcher.state === 'loading' && !isPreview(fetcher.data))
  )
}

function savedResult(outcome: PolicyResult | undefined) {
  return outcome &&
    'ok' in outcome &&
    outcome.ok &&
    outcome.code === 'ok' &&
    'shortenedLinkCount' in outcome
    ? outcome
    : undefined
}

// The dialog keeps showing the last preview and failure while it closes.
function useConfirmation(
  data: PolicyResult | undefined,
  nativePreview: PolicyPreview | null,
) {
  const [confirming, setConfirming] = useState(nativePreview)
  const [shown, setShown] = useState(nativePreview)
  const [closingFailure, setClosingFailure] = useState<string | null>(null)
  useAdjustOnChange(data, (next) => {
    if (isPreview(next)) {
      setConfirming(next)
      setShown(next)
      setClosingFailure(null)
    } else if (next && !('ok' in next && !next.ok)) setConfirming(null)
  })
  return {
    confirming,
    shown,
    closingFailure,
    close(failure: string | null) {
      setClosingFailure(failure)
      setConfirming(null)
    },
  }
}

function useExternalAccessSubmission() {
  const fetcher = useFetcher<typeof clientAction>()
  const nativeResult = resultOf(useActionData<typeof clientAction>(), false)
  const pending = isSubmitting(fetcher)
  const dialog = useConfirmation(
    fetcher.data,
    isPreview(nativeResult) ? nativeResult : null,
  )
  const { confirming } = dialog
  const [settled, setSettled] = useState<PolicyResult>()
  const result = useSettingsFormResult(fetcher.data ?? nativeResult, pending)
  const outcome = result.outcome === settled ? undefined : result.outcome
  const failure = outcome && !outcome.ok ? outcome.code : null
  const dialogFailure = confirming && !pending ? failure : null
  return {
    fetcher,
    pending,
    confirming,
    lastResult: result.lastResult,
    formProps: result.formProps,
    nativeDraft: fetcher.data ? undefined : draftOf(nativeResult),
    nativeValues: fetcher.data ? undefined : nativeValuesOf(nativeResult),
    saved: savedResult(outcome),
    formFailure: confirming ? null : failure,
    shown: dialog.shown,
    dialogFailure: confirming ? dialogFailure : dialog.closingFailure,
    confirm() {
      if (confirming)
        void fetcher.submit(confirmationForm(confirming), { method: 'post' })
    },
    settle() {
      dialog.close(dialogFailure)
      setSettled(result.outcome)
    },
  }
}

function ExternalAccessForm({ policy }: { policy: WorkspaceLinkPolicy }) {
  const shell = useOutletContext<SettingsLayoutContext>()
  const { t } = useT()
  const canEditSwitches =
    planTier(policy.plan) === 'team' && shell.currentUserIsAdmin
  const canEditExpiry = shell.currentUserIsAdmin
  const canEdit = canEditSwitches || canEditExpiry
  const submission = useExternalAccessSubmission()
  const resume = useResumeSubmission()
  const { pending, nativeDraft } = submission
  const stored = policyDraft(policy, canEditSwitches)
  const [typed, setTyped] = useState<TypedDays>(() => ({
    defaultDays: nativeDraft?.defaultDays || stored.defaultDays,
    maxDays: nativeDraft?.maxDays || stored.maxDays,
  }))
  const storedValues = shownValues(stored, typed)
  const [attempt, setAttempt] = useState(0)
  const { form, fields, intent } = useForm(externalAccessFormSchema, {
    id: FORM_ID,
    lastResult: submission.lastResult,
    defaultValue: nativeDraft ? shownValues(nativeDraft, typed) : storedValues,
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onInput(event) {
      const { name, value } = event.target as HTMLInputElement
      setAttempt(0)
      if ((name === 'defaultDays' || name === 'maxDays') && value !== '')
        setTyped((current) => ({ ...current, [name]: value }))
    },
  })
  const dirtyFrom = changedFrom(submittedValues(stored))
  const { nativeValues } = submission
  const dirty = useFormData(FORM_ID, dirtyFrom, {
    fallback: nativeValues ? dirtyFrom(nativeValues) : false,
  })
  const saved = submission.saved
  const problem = useResultProblem(submission.lastResult)
  const discard = () => {
    if (pending) return
    intent.reset({ defaultValue: storedValues })
    submission.settle()
    document.getElementById(SAVE_ID)?.focus()
  }

  return (
    <SettingsPage>
      <submission.fetcher.Form
        method="post"
        className="gap-section flex flex-col"
        {...submission.formProps({
          ...form.props,
          onSubmit(event) {
            if (!isConformIntent(event, form.intentName))
              setAttempt((count) => count + 1)
            form.props.onSubmit(event)
          },
        })}
      >
        <input type="hidden" name="intent" value={UPDATE_INTENT} />
        <ExternalAccessPolicySection
          policy={policy}
          field={form.getField('linkSharingEnabled')}
          canEdit={canEdit}
          canEditSwitches={canEditSwitches}
          pending={pending}
          resume={resume}
          isAdmin={shell.currentUserIsAdmin}
        />
        <ExternalAccessExpiryFields
          fields={fields}
          disabled={!canEditExpiry}
          pending={pending}
          guidance={
            canEditExpiry ? undefined : t('externalAccess.expiry.managerOnly')
          }
          shortened={saved?.shortenedLinkCount ?? 0}
          attempt={attempt}
        />
        {canEdit ? (
          <SaveRow
            pending={pending}
            saved={saved !== undefined}
            dirty={dirty}
            problem={
              problem.text ? { id: form.errorId, text: problem.text } : null
            }
            submitRef={problem.targetRef}
            messageRef={problem.messageRef}
            announcement={problem.announcement}
            onDiscard={discard}
          />
        ) : null}
        {submission.formFailure ? (
          <StatusBanner status={submission.formFailure} />
        ) : null}
      </submission.fetcher.Form>
      {isPlanInTier(policy.plan, 'team') ? null : (
        <resume.fetcher.Form
          id={RESUME_FORM_ID}
          method="post"
          {...resume.formProps}
        >
          <input type="hidden" name="intent" value={RESUME_INTENT} />
        </resume.fetcher.Form>
      )}
      <ExpiryConfirmation submission={submission} />
    </SettingsPage>
  )
}

function SaveRow({
  pending,
  saved,
  dirty,
  problem,
  submitRef,
  messageRef,
  announcement,
  onDiscard,
}: {
  pending: boolean
  saved: boolean
  dirty: boolean
  problem: { id: string; text: string } | null
  submitRef: (node: HTMLButtonElement | null) => void
  messageRef: (node: HTMLElement | null) => void
  announcement: string | null
  onDiscard: () => void
}) {
  const { t } = useT()
  return (
    <Stack gap="2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SubmitButton
          ref={submitRef}
          announcement={announcement}
          id={SAVE_ID}
          size="sm"
          label={t('externalAccess.save')}
          pendingLabel={t('externalAccess.saving')}
          pending={pending}
          aria-describedby={problem?.id}
          className="max-sm:min-h-11"
        />
        {saved ? (
          <SavedStatus />
        ) : dirty ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-disabled={pending || undefined}
              className={`${lockedClassName} max-sm:min-h-11`}
              onClick={onDiscard}
            >
              {t('externalAccess.discard')}
            </Button>
            <p className="m-0 text-sm font-medium">
              {t('externalAccess.unsaved')}
            </p>
          </>
        ) : null}
      </div>
      {problem ? (
        <FormProblem ref={messageRef} id={problem.id}>
          {problem.text}
        </FormProblem>
      ) : null}
    </Stack>
  )
}

function ExpiryConfirmation({
  submission,
}: {
  submission: ReturnType<typeof useExternalAccessSubmission>
}) {
  const { t, tPlural } = useT()
  const { shown, dialogFailure: failure } = submission
  const count = shown?.shortenedLinkCount ?? 0
  const days = shown?.maximumDays ?? ''
  return (
    <ConfirmActionDialog
      open={submission.confirming !== null}
      returnFocusId={SAVE_ID}
      awaitResult
      destructive={count > 0}
      onOpenChange={(open) => {
        if (!open) submission.settle()
      }}
      title={t(
        count === 0
          ? 'externalAccess.expiry.confirmZeroTitle'
          : 'externalAccess.expiry.confirmTitle',
        { days },
      )}
      description={
        count === 0
          ? t('externalAccess.expiry.confirmZeroBody')
          : tPlural('externalAccess.expiry.confirmBody', count, { days })
      }
      action={
        count === 0
          ? t('externalAccess.save')
          : tPlural('externalAccess.expiry.confirmShorten', count)
      }
      pendingLabel={t('externalAccess.saving')}
      dismissLabel={t('externalAccess.keepEditing')}
      pending={submission.pending}
      result={
        failure ? (
          <NoticeBanner kind="error">
            {t(settingsNotice(failure).message)}
          </NoticeBanner>
        ) : null
      }
      onConfirm={submission.confirm}
    />
  )
}

function resumeGuidanceKey(policy: WorkspaceLinkPolicy, isAdmin: boolean) {
  if (isAdmin || planTier(policy.plan) === 'team') return
  if (!policy.linkSharingEnabled)
    return 'externalAccess.resume.adminOnly.linkSharing'
}

function ExternalAccessPolicySection({
  policy,
  field,
  canEdit,
  canEditSwitches,
  pending,
  resume,
  isAdmin,
}: {
  policy: WorkspaceLinkPolicy
  field: FieldMetadata<unknown, TKey[]>
  canEdit: boolean
  canEditSwitches: boolean
  pending: boolean
  resume: ResumeSubmission
  isAdmin: boolean
}) {
  const { t } = useT()
  const resumeGuidance = resumeGuidanceKey(policy, isAdmin)
  return (
    <SettingsSection
      description={t('externalAccess.body')}
      readOnlyGuidance={resumeGuidance && t(resumeGuidance)}
    >
      {canEdit ? (
        <TeamMutedParagraph>
          {t('externalAccess.saveInstructions')}
        </TeamMutedParagraph>
      ) : null}
      <div className="gap-field flex flex-col">
        <div className="border-divider flex items-center justify-between gap-4 border-b pb-3">
          <span className="min-w-0 text-sm font-semibold">
            {t('externalAccess.plan')}
          </span>
          <span className="bg-muted shrink-0 rounded-full px-2 py-1 text-xs font-semibold whitespace-nowrap">
            {t(`externalAccess.planLabel.${policy.plan}`)}
          </span>
        </div>

        {!isPlanInTier(policy.plan, 'team') ? (
          <PlusPolicyStatus
            plan={policy.plan}
            enabled={policy.linkSharingEnabled}
            canResume={isAdmin}
            resume={resume}
            t={t}
          />
        ) : (
          <PolicyToggle
            field={field}
            defaultChecked={
              canEditSwitches
                ? field.defaultOptions.includes(CHECKED)
                : policy.linkSharingEnabled
            }
            disabled={!canEditSwitches}
            pending={pending}
            title={t('externalAccess.linkSharing')}
            description={toggleDescription(policy.plan, canEditSwitches, t)}
          />
        )}
      </div>
    </SettingsSection>
  )
}

type ExpiryFieldset = Fieldset<z.input<typeof externalAccessFormSchema>, TKey[]>

function useCheckbox(defaultChecked: boolean) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const control = useControl({
    defaultChecked,
    value: CHECKED,
    onFocus: () => buttonRef.current?.focus(),
  })
  const [changing, setChanging] = useState<boolean | null>(null)
  return {
    control,
    buttonRef,
    defaultChecked,
    checked: changing ?? control.checked ?? defaultChecked,
    change(next: boolean) {
      flushSync(() => setChanging(next))
      control.change(next)
      setChanging(null)
    },
  }
}

type PolicyBox = ReturnType<typeof useCheckbox>

function PolicyCheckbox({
  box,
  id,
  name,
  disabled,
  pending,
  invalid,
  ariaDescribedBy,
  onCheckedChange,
  className,
}: {
  box: PolicyBox
  id?: string
  name: string
  disabled: boolean
  pending: boolean
  invalid?: boolean
  ariaDescribedBy?: string
  onCheckedChange?: (checked: boolean) => void
  className?: string
}) {
  return (
    <Checkbox
      ref={box.buttonRef}
      id={id}
      data-policy-control={name}
      checked={box.checked}
      disabled={disabled}
      aria-disabled={pending || undefined}
      aria-invalid={invalid || undefined}
      aria-describedby={ariaDescribedBy || undefined}
      onCheckedChange={(next) => {
        if (pending) return
        if (onCheckedChange) onCheckedChange(next === true)
        else box.change(next === true)
      }}
      className={cn(
        'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
        className,
      )}
    />
  )
}

function BoxInput({
  box,
  name,
  disabled,
}: {
  box: PolicyBox
  name: string
  disabled: boolean
}) {
  return (
    <BaseControl
      type="checkbox"
      name={name}
      value={CHECKED}
      defaultChecked={box.defaultChecked}
      disabled={disabled}
      ref={box.control.register}
    />
  )
}

function ExpiryFieldError({
  field,
  vars,
}: {
  field: { errors?: TKey[]; errorId: string } | undefined
  vars: Record<string, string | number>
}) {
  const { t } = useT()
  const error = field?.errors?.[0]
  return error ? (
    <FieldError id={field.errorId} announce={false} className="col-span-full">
      {t(error, vars)}
    </FieldError>
  ) : null
}

type ShownError = { errors?: TKey[] } | undefined

function isConformIntent(
  event: FormEvent<HTMLFormElement>,
  intentName: string,
) {
  const { submitter } = event.nativeEvent as SubmitEvent
  return submitter?.getAttribute('name') === intentName
}

function ExpiryAnnouncement({
  attempt,
  shown,
  vars,
}: {
  attempt: number
  shown: Array<[label: string, field: ShownError]>
  vars: Record<string, string | number>
}) {
  const { t, tPlural } = useT()
  const messages = shown.flatMap(([label, field]) => {
    const error = field?.errors?.[0]
    return error
      ? [
          t('externalAccess.fieldError', {
            field: label,
            message: t(error, vars),
          }),
        ]
      : []
  })
  const summary =
    messages.length > 1
      ? tPlural('externalAccess.fieldsNeedAttention', messages.length)
      : messages[0]
  return (
    <p role="status" className="sr-only">
      {attempt > 0 && summary
        ? `${summary}${attempt % 2 === 0 ? '\u00a0' : ''}`
        : null}
    </p>
  )
}

function DaysInput({
  field,
  labelledBy,
  unitId,
  guidanceId,
  disabled,
  pending,
  required,
}: {
  field: FieldMetadata<unknown, TKey[]>
  labelledBy: string
  unitId: string
  guidanceId?: string
  disabled: boolean
  pending: boolean
  required: boolean
}) {
  const { t } = useT()
  return (
    <div className="gap-inline flex items-center">
      <Input
        id={field.id}
        className="w-24 flex-none scroll-mb-16"
        name={field.name}
        type="number"
        inputMode="numeric"
        min={EXPIRY_DAYS_BOUNDS.min}
        max={EXPIRY_DAYS_BOUNDS.max}
        step={1}
        defaultValue={field.defaultValue}
        placeholder={required ? undefined : '—'}
        disabled={disabled}
        readOnly={pending}
        required={required}
        aria-labelledby={labelledBy}
        aria-invalid={field.ariaInvalid}
        aria-describedby={describedBy(
          unitId,
          field.errors && field.errorId,
          guidanceId,
        )}
      />
      <span id={unitId} className="text-muted-foreground text-sm">
        {t('externalAccess.expiry.days')}
      </span>
    </div>
  )
}

function ExternalAccessExpiryFields({
  fields,
  disabled,
  pending,
  guidance,
  shortened,
  attempt,
}: {
  fields: ExpiryFieldset
  disabled: boolean
  pending: boolean
  guidance?: string
  shortened: number
  attempt: number
}) {
  const { t, tPlural } = useT()
  const guidanceId = guidance ? 'expiry-guidance' : undefined
  const defaultHeadingId = useId()
  const maxHeadingId = useId()
  const defaultUnitId = useId()
  const maxUnitId = useId()
  const hintId = useId()
  const defaultUnlimited = useCheckbox(
    fields.defaultUnlimited.defaultValue === CHECKED,
  )
  const maxUnlimited = useCheckbox(fields.maxUnlimited.defaultValue === CHECKED)
  const typedMax = useFormData(
    FORM_ID,
    (values) => values.get(fields.maxDays.name) ?? '',
    { fallback: fields.maxDays.defaultValue },
  )
  const vars = { ...EXPIRY_DAYS_BOUNDS, days: typedMax }
  const noExpirationAllowed = maxUnlimited.checked
  const restore = (field: 'defaultDays' | 'maxDays', maximum: string) => {
    const input = document.getElementById(fields[field].id)
    if (!(input instanceof HTMLInputElement)) return ''
    if (input.value === '') input.value = restoredExpiryDays(field, maximum)
    return input.value
  }
  const defaultError = fields.defaultDays.errors
    ? fields.defaultDays
    : fields.defaultUnlimited.errors
      ? fields.defaultUnlimited
      : undefined
  const maxError = fields.maxDays.errors ? fields.maxDays : undefined
  const defaultLabel = t('externalAccess.expiry.default')
  const maxLabel = t('externalAccess.expiry.max')
  return (
    <SettingsSection
      title={t('externalAccess.expiry.title')}
      description={t('externalAccess.expiry.body')}
      guidanceId={guidanceId}
      readOnlyGuidance={guidance}
    >
      <div className="gap-field flex flex-col">
        <SettingsSubsection title={defaultLabel} headingId={defaultHeadingId}>
          <ExpiryRow
            days={
              <DaysInput
                field={fields.defaultDays}
                labelledBy={defaultHeadingId}
                unitId={defaultUnitId}
                guidanceId={guidanceId}
                disabled={disabled || defaultUnlimited.checked}
                pending={pending}
                required={!defaultUnlimited.checked}
              />
            }
            error={<ExpiryFieldError field={defaultError} vars={vars} />}
            unlimited={
              <ExpiryCheckbox
                label={t('externalAccess.expiry.defaultUnlimited')}
                hint={t('externalAccess.expiry.defaultUnlimitedHint')}
                hintId={hintId}
                hintShown={!noExpirationAllowed}
              >
                <PolicyCheckbox
                  box={defaultUnlimited}
                  name={fields.defaultUnlimited.name}
                  disabled={disabled || !noExpirationAllowed}
                  pending={pending}
                  onCheckedChange={(checked) => {
                    if (!checked) restore('defaultDays', '')
                    defaultUnlimited.change(checked)
                  }}
                  invalid={fields.defaultUnlimited.ariaInvalid}
                  ariaDescribedBy={describedBy(
                    !noExpirationAllowed && hintId,
                    fields.defaultUnlimited.errors &&
                      fields.defaultUnlimited.errorId,
                    guidanceId,
                  )}
                />
              </ExpiryCheckbox>
            }
          />
          <BoxInput
            box={defaultUnlimited}
            name={fields.defaultUnlimited.name}
            disabled={disabled || !noExpirationAllowed}
          />
        </SettingsSubsection>
        <SettingsSubsection title={maxLabel} headingId={maxHeadingId}>
          <ExpiryRow
            days={
              <DaysInput
                field={fields.maxDays}
                labelledBy={maxHeadingId}
                unitId={maxUnitId}
                guidanceId={guidanceId}
                disabled={disabled || maxUnlimited.checked}
                pending={pending}
                required={!maxUnlimited.checked}
              />
            }
            error={<ExpiryFieldError field={maxError} vars={vars} />}
            unlimited={
              <ExpiryCheckbox label={t('externalAccess.expiry.unlimited')}>
                <PolicyCheckbox
                  box={maxUnlimited}
                  name={fields.maxUnlimited.name}
                  disabled={disabled}
                  pending={pending}
                  ariaDescribedBy={guidanceId}
                  onCheckedChange={(checked) => {
                    if (!checked) {
                      const maximum = restore('maxDays', '')
                      if (defaultUnlimited.checked) {
                        restore('defaultDays', maximum)
                        defaultUnlimited.change(false)
                      }
                    }
                    maxUnlimited.change(checked)
                  }}
                />
              </ExpiryCheckbox>
            }
          />
          <BoxInput
            box={maxUnlimited}
            name={fields.maxUnlimited.name}
            disabled={disabled}
          />
        </SettingsSubsection>
        {shortened > 0 ? (
          <TeamMutedParagraph role="status" data-shortened-links>
            {tPlural('externalAccess.expiry.shortened', shortened)}
          </TeamMutedParagraph>
        ) : null}
        <ExpiryAnnouncement
          attempt={attempt}
          shown={[
            [defaultLabel, defaultError],
            [maxLabel, maxError],
          ]}
          vars={vars}
        />
      </div>
    </SettingsSection>
  )
}

function ExpiryRow({
  days,
  error,
  unlimited,
}: {
  days: ReactNode
  error: ReactNode
  unlimited: ReactNode
}) {
  return (
    <div
      data-expiry-row
      className="max-stack:grid-cols-1 gap-x-inline grid grid-cols-[auto_1fr] items-start gap-y-1.5"
    >
      {days}
      {error}
      {unlimited}
    </div>
  )
}

function ExpiryCheckbox({
  label,
  hint,
  hintId,
  hintShown = false,
  children,
}: {
  label: string
  hint?: string
  hintId?: string
  hintShown?: boolean
  children: ReactNode
}) {
  return (
    <div className="max-stack:col-start-1 max-stack:row-start-auto col-start-2 row-start-1 flex flex-col gap-0.5 pt-1.5">
      <label className="flex items-center gap-2 text-sm whitespace-nowrap">
        {children}
        {label}
      </label>
      {hint ? (
        <p
          id={hintId}
          className={cn(
            'text-muted-foreground m-0 pl-6 text-xs',
            !hintShown && 'invisible',
          )}
        >
          {hint}
        </p>
      ) : null}
    </div>
  )
}

function PlusPolicyStatus({
  plan,
  enabled,
  canResume,
  resume,
  t,
}: {
  plan: 'free' | 'plus'
  enabled: boolean
  canResume: boolean
  resume: ResumeSubmission
  t: ReturnType<typeof useT>['t']
}) {
  const resumed = resume.resumed && enabled
  return (
    <>
      <div className="border-divider flex items-start justify-between gap-3 border-b pb-3 last:border-b-0 last:pb-0">
        <span className="flex min-w-0 flex-col gap-1">
          <strong className="text-sm">{t('externalAccess.linkSharing')}</strong>
          <span
            ref={resumed ? focusNode : undefined}
            tabIndex={resumed ? -1 : undefined}
            className={cn(
              'text-muted-foreground text-sm',
              focusReturnTargetClassName,
            )}
          >
            {t(
              enabled
                ? `externalAccess.linkSharing.${plan}`
                : `externalAccess.linkSharing.${plan}Disabled`,
            )}
          </span>
        </span>
        {!enabled && canResume ? (
          <SubmitButton
            form={RESUME_FORM_ID}
            id="resume-linkSharing"
            size="sm"
            variant="outline"
            label={t('externalAccess.linkSharing.resume')}
            pendingLabel={t('externalAccess.linkSharing.resuming')}
            pending={resume.pending}
          />
        ) : null}
      </div>
      {resume.failure ? <StatusBanner status={resume.failure} /> : null}
    </>
  )
}

function toggleDescription(
  plan: BillingPlan,
  canEdit: boolean,
  t: ReturnType<typeof useT>['t'],
) {
  if (plan === 'free') return t('externalAccess.linkSharing.free')
  if (planTier(plan) === 'individual')
    return t('externalAccess.linkSharing.plus')
  return canEdit
    ? t('externalAccess.linkSharing.team')
    : t('externalAccess.readOnly')
}

function PolicyToggle({
  field,
  defaultChecked,
  disabled,
  pending,
  title,
  description,
}: {
  field: FieldMetadata<unknown, TKey[]>
  defaultChecked: boolean
  disabled: boolean
  pending: boolean
  title: string
  description: string
}) {
  const box = useCheckbox(defaultChecked)
  const id = useId()
  const descriptionId = useId()
  return (
    <div className="border-divider border-b pb-3 last:border-b-0 last:pb-0">
      {disabled ? null : (
        <input type="hidden" name={field.name} value="false" />
      )}
      <BoxInput box={box} name={field.name} disabled={disabled} />
      <div className="flex items-start gap-3">
        <PolicyCheckbox
          box={box}
          id={id}
          name={field.name}
          disabled={disabled}
          pending={pending}
          ariaDescribedBy={descriptionId}
          className="size-4 self-start"
        />
        <span className="flex min-w-0 flex-col gap-1">
          <label htmlFor={id} className="text-sm font-bold">
            {title}
          </label>
          <span id={descriptionId} className="text-muted-foreground text-sm">
            {description}
          </span>
        </span>
      </div>
    </div>
  )
}
