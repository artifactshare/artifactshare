import {
  CheckIcon,
  ClockIcon,
  EnvelopeSimpleIcon,
  InfoIcon,
  type Icon,
} from '@phosphor-icons/react'
import {
  BaseControl,
  useControl,
  useFormData,
  type SubmissionResult,
} from '@conform-to/react/future'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Form, Link, useNavigation } from 'react-router'
import { PublicFooter } from '~/components/app/public-footer'
import { PUBLIC_MAIN_ID, PublicHeader } from '~/components/app/public-header'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { Alert, AlertDescription } from '@artifactshare/ui/alert'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@artifactshare/ui/alert-dialog'
import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { FormProblem } from '~/components/form/form-problem'
import { SubmitButton } from '~/components/form/submit-button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from '@artifactshare/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import { Textarea } from '@artifactshare/ui/textarea'
import { useCopyState } from '~/hooks/use-copy-state'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { withLang } from '~/lib/connect-link'
import { useForm } from '~/lib/forms'
import {
  EARLY_ACCESS_AI_TOOLS,
  EARLY_ACCESS_NOTE_MAX,
  EARLY_ACCESS_USE_CASES,
  earlyAccessFormSchema,
} from '~/lib/skill-early-access'
import { cn } from '@artifactshare/ui/utils'
import type {
  EarlyAccessFormModel,
  EarlyAccessPageModel,
  StatusCard,
  WorkspaceOption,
} from '../+page-model.server'

export type EarlyAccessActionResult =
  | { error: 'invalid' | 'interrupted'; result: SubmissionResult<TKey[]> }
  | { error: 'cooling-down' | 'rate-limited'; at: string }
  | { error: 'not-allowed' | 'already-approved' | 'failed' }
  | { error: 'withdraw-failed' | 'withdraw-interrupted'; requestId: string }

type WithdrawRefusal = Extract<EarlyAccessActionResult, { requestId: string }>

type EarlyAccessRefusal = Exclude<
  EarlyAccessActionResult,
  { result: SubmissionResult<TKey[]> } | WithdrawRefusal
>

function formResult(result: EarlyAccessActionResult | null) {
  return result && 'result' in result ? result.result : null
}

const SUPPORT_EMAIL = 'support@artifactshare.com'
const linkClassName = 'text-link underline underline-offset-2'
const metaClassName = 'text-muted-foreground text-sm'

export function EarlyAccessPage({
  model,
  notice,
  result,
}: {
  model: EarlyAccessPageModel
  notice: 'updated' | 'withdrawn' | null
  result: EarlyAccessActionResult | null
}) {
  const { t } = useT()
  const lede =
    model.kind === 'signed-out'
      ? t('skillsEarlyAccess.lede')
      : model.kind === 'applicant' &&
          model.form !== null &&
          model.statuses.length === 0
        ? t('skillsEarlyAccess.formLede')
        : null
  return (
    <>
      <PublicHeader />
      <main
        id={PUBLIC_MAIN_ID}
        className="text-foreground mx-auto w-full max-w-2xl px-6 pt-12 pb-20 max-sm:px-4 max-sm:pt-8"
      >
        <Stack gap="8">
          <Stack gap="3">
            <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance sm:text-3xl">
              {t('skillsEarlyAccess.title')}
            </h1>
            {lede ? (
              <p className="text-muted-foreground max-w-prose text-base">
                {lede}
              </p>
            ) : null}
          </Stack>
          {notice ? (
            <Alert role="status">
              <AlertDescription>
                {t(
                  notice === 'updated'
                    ? 'skillsEarlyAccess.alert.updated'
                    : 'skillsEarlyAccess.alert.withdrawn',
                )}
              </AlertDescription>
            </Alert>
          ) : null}
          {model.kind === 'signed-out' ? (
            <SignedOut signInHref={model.signInHref} />
          ) : null}
          {model.kind === 'member' ? <MemberCard model={model} /> : null}
          {model.kind === 'applicant' ? (
            <Applicant model={model} result={result} />
          ) : null}
        </Stack>
      </main>
      <PublicFooter />
    </>
  )
}

function Fact({
  icon: FactIcon,
  title,
  children,
  tone,
}: {
  icon: Icon
  title: string
  children: ReactNode
  tone: 'check' | 'info'
}) {
  return (
    <li className="grid grid-cols-[1.25rem_1fr] items-start gap-2.5">
      <FactIcon
        size={16}
        aria-hidden="true"
        className={cn(
          'translate-y-1',
          tone === 'check' ? 'text-success' : 'text-muted-foreground',
        )}
      />
      <span>
        <strong className="font-semibold">{title}</strong>{' '}
        <span className="text-muted-foreground">{children}</span>
      </span>
    </li>
  )
}

function SignedOut({ signInHref }: { signInHref: string }) {
  const { t, locale } = useT()
  return (
    <Stack gap="8">
      <Stack gap="3" asChild>
        <ul className="text-sm">
          <Fact
            icon={InfoIcon}
            tone="info"
            title={t('skillsEarlyAccess.fact.who')}
          >
            {t('skillsEarlyAccess.fact.whoBody')}
          </Fact>
          <Fact
            icon={CheckIcon}
            tone="check"
            title={t('skillsEarlyAccess.fact.free')}
          >
            {t('skillsEarlyAccess.fact.freeBody')}
          </Fact>
          <Fact
            icon={CheckIcon}
            tone="check"
            title={t('skillsEarlyAccess.fact.result')}
          >
            {t('skillsEarlyAccess.fact.resultBody')}
          </Fact>
          <Fact
            icon={InfoIcon}
            tone="info"
            title={t('skillsEarlyAccess.fact.connect')}
          >
            {t('skillsEarlyAccess.fact.connectBefore')}
            <Link className={linkClassName} to={withLang('/connect', locale)}>
              {t('skillsEarlyAccess.fact.connectLink')}
            </Link>
            {t('skillsEarlyAccess.fact.connectAfter')}
          </Fact>
        </ul>
      </Stack>
      <div>
        <Button asChild size="lg">
          <Link to={signInHref}>{t('skillsEarlyAccess.signIn')}</Link>
        </Button>
      </div>
      <p className="border-divider text-muted-foreground border-t pt-6 text-sm">
        {t('skillsEarlyAccess.privacyBefore')}
        <Link className={linkClassName} to={withLang('/privacy', locale)}>
          {t('skillsEarlyAccess.privacyLink')}
        </Link>
        {t('skillsEarlyAccess.privacyAfter')}
      </p>
    </Stack>
  )
}

function StatusHeader({
  icon: StatusIcon,
  tone,
  title,
  children,
}: {
  icon: Icon
  tone: 'wait' | 'ok' | 'info' | 'no'
  title: string
  children: ReactNode
}) {
  return (
    <div className="grid grid-cols-[auto_1fr] gap-3.5">
      <span
        aria-hidden="true"
        className={cn(
          'grid size-8 place-items-center rounded-full',
          tone === 'ok' && 'bg-success-soft text-success',
          (tone === 'wait' || tone === 'info') && 'bg-link-soft text-link',
          tone === 'no' && 'bg-chip-muted text-muted-foreground',
        )}
      >
        <StatusIcon size={16} />
      </span>
      <Stack gap="1">
        <h2 className="text-base font-semibold text-balance">{title}</h2>
        <div className="text-muted-foreground text-sm">{children}</div>
      </Stack>
    </div>
  )
}

function SwitchAccount({ href }: { href: string }) {
  const { t } = useT()
  return (
    <>
      <Link className={linkClassName} to={href} reloadDocument>
        {t('skillsEarlyAccess.switchAccount')}
      </Link>
      {t('skillsEarlyAccess.workspaceHintAfter')}
    </>
  )
}

function MemberCard({
  model,
}: {
  model: Extract<EarlyAccessPageModel, { kind: 'member' }>
}) {
  const { t } = useT()
  const { state, copy } = useCopyState(model.pageUrl)
  const managers = [
    model.owner
      ? t('skillsEarlyAccess.member.owner', { name: model.owner })
      : null,
    model.admins.length > 0
      ? t('skillsEarlyAccess.member.admins', {
          names: model.admins.join(t('skillsEarlyAccess.listSeparator')),
        })
      : null,
  ].filter((line): line is string => line !== null)
  return (
    <Stack gap="5" asChild>
      <section>
        <StatusHeader
          icon={InfoIcon}
          tone="info"
          title={t('skillsEarlyAccess.member.title')}
        >
          {t('skillsEarlyAccess.member.body', {
            workspace: model.workspaceName,
          })}
        </StatusHeader>
        <Inline gap="3" align="center" wrap>
          <Button type="button" variant="outline" onClick={copy}>
            {t('skillsEarlyAccess.member.copy')}
          </Button>
          {managers.length > 0 ? (
            <span className={metaClassName}>{managers.join(' ・ ')}</span>
          ) : null}
          <span role="status" className="text-sm">
            {state === 'copied'
              ? t('skillsEarlyAccess.member.copied')
              : state === 'failed'
                ? t('skillsEarlyAccess.member.copyFailed')
                : null}
          </span>
        </Inline>
        <p className={metaClassName}>
          {t('skillsEarlyAccess.member.switchBefore')}
          <SwitchAccount href={model.switchAccountHref} />
        </p>
      </section>
    </Stack>
  )
}

function Applicant({
  model,
  result,
}: {
  model: Extract<EarlyAccessPageModel, { kind: 'applicant' }>
  result: EarlyAccessActionResult | null
}) {
  const { t } = useT()
  const several = model.statuses.length > 0 && model.form !== null
  const refusal: EarlyAccessRefusal | null =
    result && !('result' in result) && !('requestId' in result) ? result : null
  const withdrawal = result && 'requestId' in result ? result : null
  const focusNewRefusal = useCallback(
    (node: HTMLElement | null) => {
      if (refusal) node?.focus()
    },
    [refusal],
  )
  return (
    <Stack gap="10">
      {refusal ? (
        <Alert variant="destructive" tabIndex={-1} ref={focusNewRefusal}>
          <AlertDescription>{resultAlert(t, refusal)}</AlertDescription>
        </Alert>
      ) : null}
      {model.statuses.length > 0 ? (
        <Stack gap="8" asChild>
          <section aria-label={t('skillsEarlyAccess.statusHeading')}>
            {model.statuses.map((status) => (
              <StatusView
                key={`${status.kind}:${status.workspaceName}`}
                status={status}
                email={model.email}
                withdrawal={withdrawal}
              />
            ))}
          </section>
        </Stack>
      ) : null}
      {model.form ? (
        <Stack gap="6" asChild>
          <section aria-label={t('skillsEarlyAccess.title')}>
            {several ? (
              <h2 className="border-divider border-t pt-8 text-lg font-semibold">
                {t('skillsEarlyAccess.applyAnother')}
              </h2>
            ) : null}
            <ApplicationForm
              key={model.form.editing?.requestId ?? 'new'}
              form={model.form}
              email={model.email}
              switchAccountHref={model.switchAccountHref}
              result={result}
            />
          </section>
        </Stack>
      ) : null}
    </Stack>
  )
}

function StatusView({
  status,
  email,
  withdrawal,
}: {
  status: StatusCard
  email: string
  withdrawal: WithdrawRefusal | null
}) {
  const { t, locale } = useT()
  if (status.kind === 'pending')
    return (
      <Stack gap="4" asChild>
        <article>
          <StatusHeader
            icon={ClockIcon}
            tone="wait"
            title={t('skillsEarlyAccess.pending.title', {
              workspace: status.workspaceName,
            })}
          >
            {t('skillsEarlyAccess.pending.body', { email })}
          </StatusHeader>
          <Steps submittedAt={status.submittedAt} />
          <Inline gap="2" wrap>
            <Button asChild variant="outline" size="sm">
              <Link to={status.editHref}>
                {t('skillsEarlyAccess.pending.edit')}
              </Link>
            </Button>
            <WithdrawButton
              requestId={status.requestId}
              workspaceName={status.workspaceName}
              result={withdrawal}
            />
          </Inline>
        </article>
      </Stack>
    )
  if (status.kind === 'approved')
    return (
      <Stack gap="5" asChild>
        <article>
          <StatusHeader
            icon={CheckIcon}
            tone="ok"
            title={t('skillsEarlyAccess.approved.title', {
              workspace: status.workspaceName,
            })}
          >
            {t('skillsEarlyAccess.approved.body', { date: status.decidedOn })}
          </StatusHeader>
          <div>
            <Button asChild>
              <Link to="/settings/workspace-skills">
                {t('skillsEarlyAccess.approved.cta')}
              </Link>
            </Button>
          </div>
        </article>
      </Stack>
    )
  return (
    <Stack gap="4" asChild>
      <article>
        <StatusHeader
          icon={InfoIcon}
          tone="no"
          title={t('skillsEarlyAccess.declined.title', {
            workspace: status.workspaceName,
          })}
        >
          {status.reason.kind === 'template' ? (
            t('skillsEarlyAccess.declineTemplate')
          ) : (
            <span lang={status.reason.lang}>{status.reason.text}</span>
          )}
        </StatusHeader>
        <p className={metaClassName}>
          {t('skillsEarlyAccess.declined.againBefore', {
            date: status.reapplyOn,
          })}
          <a
            className={linkClassName}
            href={`mailto:${SUPPORT_EMAIL}`}
            lang={locale}
          >
            {SUPPORT_EMAIL}
          </a>
          {t('skillsEarlyAccess.declined.againAfter')}
        </p>
      </article>
    </Stack>
  )
}

function Steps({ submittedAt }: { submittedAt: string }) {
  const { t } = useT()
  const steps: Array<{
    label: TKey
    state: TKey
    phase: 'done' | 'now' | 'next'
    at?: string
  }> = [
    {
      label: 'skillsEarlyAccess.step.applied',
      state: 'skillsEarlyAccess.step.done',
      phase: 'done',
      at: submittedAt,
    },
    {
      label: 'skillsEarlyAccess.step.review',
      state: 'skillsEarlyAccess.step.reviewing',
      phase: 'now',
    },
    {
      label: 'skillsEarlyAccess.step.enabled',
      state: 'skillsEarlyAccess.step.upcoming',
      phase: 'next',
    },
  ]
  return (
    <ol className="grid grid-cols-[1.25rem_1fr_auto] gap-x-2.5 text-sm sm:grid-cols-[1.25rem_1fr_auto_auto]">
      {steps.map((step) => (
        <li
          key={step.label}
          aria-current={step.phase === 'now' ? 'step' : undefined}
          className="border-divider col-span-full grid grid-cols-subgrid items-center gap-y-0.5 border-t py-2.5"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-2.5 justify-self-center rounded-full border-2',
              step.phase === 'done' && 'border-success bg-success',
              step.phase === 'now' && 'border-link bg-link-soft',
              step.phase === 'next' && 'border-border-strong',
            )}
          />
          <span>{t(step.label)}</span>
          <span
            className={cn(
              'text-xs',
              step.phase === 'now'
                ? 'text-link font-medium'
                : 'text-muted-foreground',
            )}
          >
            {t(step.state)}
          </span>
          <span className="text-muted-foreground col-start-2 text-xs tabular-nums empty:max-sm:hidden sm:col-start-auto">
            {step.at}
          </span>
        </li>
      ))}
    </ol>
  )
}

function WithdrawButton({
  requestId,
  workspaceName,
  result,
}: {
  requestId: string
  workspaceName: string
  result: WithdrawRefusal | null
}) {
  const { t } = useT()
  const navigation = useNavigation()
  const pending =
    navigation.state !== 'idle' &&
    navigation.formData?.get('intent') === 'withdraw'
  const [seenOnOpen, setSeenOnOpen] = useState<WithdrawRefusal | null>(null)
  const problem =
    result !== seenOnOpen && result?.requestId === requestId ? result : null
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (open) setSeenOnOpen(result)
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          {t('skillsEarlyAccess.pending.withdraw')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t('skillsEarlyAccess.withdraw.title')}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t('skillsEarlyAccess.withdraw.body', {
              workspace: workspaceName,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {problem ? <WithdrawProblem problem={problem} /> : null}
        <Form method="post">
          <input type="hidden" name="intent" value="withdraw" />
          <input type="hidden" name="requestId" value={requestId} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>
              {t('skillsEarlyAccess.withdraw.cancel')}
            </AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={pending}>
              {t('skillsEarlyAccess.withdraw.confirm')}
            </Button>
          </AlertDialogFooter>
        </Form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function WithdrawProblem({ problem }: { problem: WithdrawRefusal }) {
  const { t } = useT()
  const focusOnArrival = useCallback(
    (node: HTMLElement | null) => {
      if (problem) node?.focus()
    },
    [problem],
  )
  return (
    <Alert variant="destructive" tabIndex={-1} ref={focusOnArrival}>
      <AlertDescription>
        {t(
          problem.error === 'withdraw-interrupted'
            ? 'skillsEarlyAccess.alert.withdrawInterrupted'
            : 'skillsEarlyAccess.alert.withdrawFailed',
        )}
      </AlertDescription>
    </Alert>
  )
}

function optionLabel(
  t: ReturnType<typeof useT>['t'],
  option: WorkspaceOption,
): string {
  const blocked = option.blocked
  if (blocked?.kind === 'pending')
    return t('skillsEarlyAccess.workspaceOptionPending', { name: option.name })
  if (blocked?.kind === 'approved')
    return t('skillsEarlyAccess.workspaceOptionApproved', {
      name: option.name,
    })
  if (blocked?.kind === 'declined')
    return t('skillsEarlyAccess.workspaceOptionDeclined', {
      name: option.name,
      date: blocked.reapplyOn,
    })
  return t('skillsEarlyAccess.workspaceOption', {
    name: option.name,
    plan: option.plan,
    count: option.memberCount,
  })
}

function resultAlert(
  t: ReturnType<typeof useT>['t'],
  result: EarlyAccessRefusal,
): string {
  switch (result.error) {
    case 'rate-limited':
      return t('skillsEarlyAccess.alert.rateLimited', { time: result.at })
    case 'cooling-down':
      return t('skillsEarlyAccess.alert.coolingDown', { date: result.at })
    case 'not-allowed':
      return t('skillsEarlyAccess.alert.notAllowed')
    case 'already-approved':
      return t('skillsEarlyAccess.alert.alreadyApproved')
    case 'failed':
      return t('skillsEarlyAccess.alert.failed')
  }
}

function ApplicationForm({
  form: model,
  email,
  switchAccountHref,
  result,
}: {
  form: EarlyAccessFormModel
  email: string
  switchAccountHref: string
  result: EarlyAccessActionResult | null
}) {
  const { t } = useT()
  const navigation = useNavigation()
  const lastResult = formResult(result)
  const { form, fields } = useForm(earlyAccessFormSchema, {
    lastResult,
    defaultValue: {
      workspaceId: model.selectedWorkspaceId ?? '',
      useCases: model.editing?.useCases ?? [],
      aiTools: model.editing?.aiTools ?? [],
      note: model.editing?.note ?? '',
    },
  })
  const workspaceId = useFormData(
    form.id,
    (data) => data.get(fields.workspaceId.name),
    { fallback: fields.workspaceId.defaultValue },
  )
  const submitting =
    navigation.state !== 'idle' &&
    navigation.formData?.get('intent') === 'submit'
  const submitLock = useSubmitLock(submitting, result)
  const chosen = model.options.find((option) => option.id === workspaceId)
  const errorText = (errors: TKey[] | undefined) =>
    errors?.[0] ? t(errors[0], { max: EARLY_ACCESS_NOTE_MAX }) : null
  const { label: submitLabel, pendingLabel } = submitLabels(
    t,
    model.editing !== null,
    chosen?.name,
  )
  const problem = useResultProblem(lastResult)
  const formError = problem.text
  return (
    <Stack gap="6" asChild>
      <Form method="post" {...form.props} {...submitLock(form.props.onSubmit)}>
        <input type="hidden" name="intent" value="submit" />
        <WorkspaceField
          name={fields.workspaceId.name}
          defaultValue={fields.workspaceId.defaultValue}
          options={model.options}
          error={errorText(fields.workspaceId.errors)}
          switchAccountHref={switchAccountHref}
        />
        <ChoiceSet
          name={fields.useCases.name}
          defaultOptions={fields.useCases.defaultOptions}
          legend={t('skillsEarlyAccess.useCases')}
          values={EARLY_ACCESS_USE_CASES}
          labelKey={(value) => `skillsEarlyAccess.useCase.${value}`}
          error={errorText(fields.useCases.errors)}
        />
        <ChoiceSet
          name={fields.aiTools.name}
          defaultOptions={fields.aiTools.defaultOptions}
          legend={t('skillsEarlyAccess.aiTools')}
          values={EARLY_ACCESS_AI_TOOLS}
          labelKey={(value) => `skillsEarlyAccess.aiTool.${value}`}
          error={errorText(fields.aiTools.errors)}
        />
        <NoteField
          formId={form.id}
          name={fields.note.name}
          defaultValue={fields.note.defaultValue}
          error={errorText(fields.note.errors)}
        />
        <Field
          aria-labelledby="early-access-email-label"
          aria-describedby="early-access-email-hint"
        >
          <FieldTitle id="early-access-email-label" className="leading-snug">
            {t('skillsEarlyAccess.resultTo')}
          </FieldTitle>
          <p className="bg-muted flex items-center gap-2 rounded-md px-2.5 py-2 text-sm">
            <EnvelopeSimpleIcon size={16} aria-hidden="true" />
            <span className="min-w-0 break-all">{email}</span>
          </p>
          <FieldDescription id="early-access-email-hint">
            {t('skillsEarlyAccess.resultToHint')}
          </FieldDescription>
        </Field>
        {formError ? (
          <FormProblem ref={problem.messageRef} id={form.errorId}>
            {formError}
          </FormProblem>
        ) : null}
        <Inline gap="3" align="center" wrap>
          <SubmitButton
            ref={problem.targetRef}
            announcement={problem.announcement}
            label={submitLabel}
            pendingLabel={pendingLabel}
            pending={submitting}
            aria-describedby={formError ? form.errorId : undefined}
            size="lg"
            className="h-auto min-h-9 max-w-full py-1.5 whitespace-normal max-sm:min-h-11 max-sm:w-full"
          />
          {model.editing ? (
            <Button asChild variant="ghost" size="lg">
              <Link to={model.editing.cancelHref}>
                {t('skillsEarlyAccess.cancel')}
              </Link>
            </Button>
          ) : null}
        </Inline>
      </Form>
    </Stack>
  )
}

function RequiredMark({ label }: { label: string }) {
  return (
    <span className="text-muted-foreground text-xs font-normal">{label}</span>
  )
}

function submitLabels(
  t: ReturnType<typeof useT>['t'],
  editing: boolean,
  workspace: string | undefined,
) {
  if (editing)
    return {
      label: t('skillsEarlyAccess.update'),
      pendingLabel: t('skillsEarlyAccess.updating'),
    }
  return {
    label: workspace
      ? t('skillsEarlyAccess.submit', { workspace })
      : t('skillsEarlyAccess.submitNoWorkspace'),
    pendingLabel: t('skillsEarlyAccess.submitting'),
  }
}

function WorkspaceField({
  name,
  defaultValue,
  options,
  error,
  switchAccountHref,
}: {
  name: string
  defaultValue: string
  options: WorkspaceOption[]
  error: string | null
  switchAccountHref: string
}) {
  const { t } = useT()
  const only = options.length === 1 ? options[0] : undefined
  const describedBy = error
    ? 'early-access-workspace-hint early-access-workspace-error'
    : 'early-access-workspace-hint'
  const fixed = only && only.blocked === null ? only : undefined
  const label = (
    <>
      {t('skillsEarlyAccess.workspace')}
      <RequiredMark label={t('skillsEarlyAccess.required')} />
    </>
  )
  return (
    <Field
      data-invalid={error ? true : undefined}
      aria-labelledby={fixed ? 'early-access-workspace-label' : undefined}
      aria-describedby={fixed ? describedBy : undefined}
    >
      {fixed ? (
        <FieldTitle id="early-access-workspace-label" className="leading-snug">
          {label}
        </FieldTitle>
      ) : (
        <FieldLabel htmlFor="early-access-workspace">{label}</FieldLabel>
      )}
      {fixed ? (
        <>
          <input type="hidden" name={name} value={fixed.id} />
          <p className="bg-muted rounded-md px-2.5 py-2 text-sm">
            {optionLabel(t, fixed)}
          </p>
        </>
      ) : (
        <WorkspaceSelect
          name={name}
          defaultValue={defaultValue}
          options={options}
          invalid={error !== null}
          describedBy={describedBy}
        />
      )}
      <FieldDescription id="early-access-workspace-hint">
        {t('skillsEarlyAccess.workspaceHintBefore')}
        <SwitchAccount href={switchAccountHref} />
      </FieldDescription>
      {error ? (
        <FieldError id="early-access-workspace-error" announce={false}>
          {error}
        </FieldError>
      ) : null}
    </Field>
  )
}

function WorkspaceSelect({
  name,
  defaultValue,
  options,
  invalid,
  describedBy,
}: {
  name: string
  defaultValue: string
  options: WorkspaceOption[]
  invalid: boolean
  describedBy: string
}) {
  const { t } = useT()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const control = useControl({
    defaultValue,
    onFocus: () => triggerRef.current?.focus(),
  })
  return (
    <>
      <BaseControl
        name={name}
        defaultValue={defaultValue}
        ref={control.register}
      />
      <Select value={control.value} onValueChange={control.change}>
        <SelectTrigger
          ref={triggerRef}
          id="early-access-workspace"
          className="w-full"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
        >
          <SelectValue
            placeholder={t('skillsEarlyAccess.workspacePlaceholder')}
          />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              key={option.id}
              value={option.id}
              disabled={option.blocked !== null}
            >
              {optionLabel(t, option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  )
}

function NoteField({
  formId,
  name,
  defaultValue,
  error,
}: {
  formId: string
  name: string
  defaultValue: string
  error: string | null
}) {
  const { t } = useT()
  const length = useFormData(
    formId,
    (data) => [...(data.get(name) ?? '')].length,
    { fallback: [...defaultValue].length },
  )
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor="early-access-note">
        {t('skillsEarlyAccess.note')}
        <RequiredMark label={t('skillsEarlyAccess.optional')} />
      </FieldLabel>
      <Textarea
        id="early-access-note"
        name={name}
        rows={4}
        maxLength={EARLY_ACCESS_NOTE_MAX}
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          error
            ? 'early-access-note-count early-access-note-error'
            : 'early-access-note-count'
        }
      />
      <p
        id="early-access-note-count"
        className="text-muted-foreground text-right text-xs tabular-nums"
      >
        {t('skillsEarlyAccess.noteCount', {
          n: length,
          max: EARLY_ACCESS_NOTE_MAX,
        })}
      </p>
      {error ? (
        <FieldError id="early-access-note-error" announce={false}>
          {error}
        </FieldError>
      ) : null}
    </Field>
  )
}

function ChoiceSet<T extends string>({
  name,
  defaultOptions,
  legend,
  values,
  labelKey,
  error,
}: {
  name: string
  defaultOptions: string[]
  legend: string
  values: readonly T[]
  labelKey: (value: T) => TKey
  error: string | null
}) {
  const { t } = useT()
  const firstRef = useRef<HTMLButtonElement>(null)
  const changed = useRef(false)
  const control = useControl({
    defaultValue: defaultOptions,
    onFocus: () => firstRef.current?.focus(),
  })
  const chosen = new Set(control.options)
  const errorId = `early-access-${name}-error`
  return (
    <FieldSet data-invalid={error ? true : undefined}>
      <BaseControl
        type="select"
        multiple
        name={name}
        defaultValue={defaultOptions}
        ref={control.register}
      />
      <FieldLegend variant="label" className="flex items-baseline gap-1.5">
        {legend}
        <RequiredMark label={t('skillsEarlyAccess.requiredMany')} />
      </FieldLegend>
      <div
        className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3"
        onBlur={(event) => {
          if (
            changed.current &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            control.blur()
        }}
      >
        {values.map((value, index) => {
          const id = `early-access-${name}-${value}`
          return (
            <Field key={value} orientation="horizontal">
              <Checkbox
                ref={index === 0 ? firstRef : undefined}
                id={id}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                checked={chosen.has(value)}
                onCheckedChange={(checked) => {
                  changed.current = true
                  control.change(
                    values.filter((option) =>
                      option === value ? checked === true : chosen.has(option),
                    ),
                  )
                }}
              />
              <FieldLabel
                htmlFor={id}
                className="min-h-11 font-normal sm:min-h-7"
              >
                {t(labelKey(value))}
              </FieldLabel>
            </Field>
          )
        })}
      </div>
      {error ? (
        <FieldError id={errorId} className="-mt-2" announce={false}>
          {error}
        </FieldError>
      ) : null}
    </FieldSet>
  )
}
