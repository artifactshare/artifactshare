import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useSearchParams } from 'react-router'
import { PublicFooter } from '~/components/app/public-footer'
import {
  ConsentActions,
  ConsentErrorAlert,
  ConsentStatusText,
} from '~/components/app/consent-panel'
import { FocusedFlowBrand } from '~/components/app/focused-flow-brand'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import { LandingHero, LandingShell } from '~/components/app/landing-shell'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import {
  landingDeviceCodeCardSurfaceClassName,
  landingDeviceCodeClassName,
  landingDeviceCodeLabelClassName,
  landingDeviceStepActiveClassName,
  landingDeviceStepNumActiveClassName,
  landingDeviceStepNumClassName,
  landingDeviceStepsClassName,
  landingDeviceStepSurfaceClassName,
  landingSubClassName,
  landingTitleClassName,
} from '~/components/app/landing-styles'
import { Button } from '~/components/ui/button'
import { Field, FieldError, FieldLabel } from '~/components/ui/field'
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group'
import { Input } from '~/components/ui/input'
import {
  ProjectCandidatePicker,
  type ProjectCandidateOption,
} from '~/components/app/project-candidate-picker'
import { useT } from '~/hooks/use-t'
import {
  deviceApprove,
  deviceDeny,
  deviceVerify,
  loadDeviceAgentApproval,
  signInToCurrentPage,
} from '~/lib/auth-client'
import {
  DEVICE_USER_CODE_LENGTH,
  cleanDeviceUserCode,
  deviceCodeFormSchema,
  formatDeviceUserCode,
} from '~/lib/device-code-form'
import { useForm } from '~/lib/forms'
import { userContext } from '~/middleware/context'
import { cn } from '~/lib/utils'
import type { TKey } from '~/i18n/messages'
import type { Route } from './+types/device'
import { pageTitleMeta } from '~/lib/page-title'
type Decision = 'approved' | 'denied'

type VerifyState =
  | { kind: 'idle' }
  | { kind: 'checking'; code: string }
  | { kind: 'ready'; code: string; notice: boolean }
  | { kind: 'deciding'; code: string; decision: Decision }
  | { kind: 'done'; code: string; decision: Decision }
  | { kind: 'already'; code: string }
  | { kind: 'invalid' | 'expired' | 'not_found' | 'unavailable'; code: string }

const CODE_ERROR_ID = 'device-code-error'
const CODE_ALERT_ID = 'device-code-alert'

type DeviceMessageKeys = { title: TKey; body: TKey }

function DevicePreAuth({ initialCode }: { initialCode: string }) {
  const { t } = useT()
  const displayCode = formatDeviceUserCode(initialCode) || null

  return (
    <LandingShell>
      <LandingHero>
        <FocusedFlowBrand />
        <h1 className={landingTitleClassName}>{t('device.preauth.title')}</h1>
        <p className={landingSubClassName}>{t('device.preauth.sub')}</p>

        {displayCode && (
          <Stack
            gap="2"
            align="center"
            className={landingDeviceCodeCardSurfaceClassName}
          >
            <span className={landingDeviceCodeLabelClassName}>
              {t('device.preauth.codeLabel')}
            </span>
            <span className={landingDeviceCodeClassName}>{displayCode}</span>
          </Stack>
        )}

        <Inline gap="0" align="center" asChild>
          <ol className={landingDeviceStepsClassName}>
            <Inline gap="1.5" align="center" asChild>
              <li
                className={cn(
                  landingDeviceStepSurfaceClassName,
                  landingDeviceStepActiveClassName,
                )}
              >
                <span
                  className={cn(
                    landingDeviceStepNumClassName,
                    landingDeviceStepNumActiveClassName,
                  )}
                >
                  1
                </span>
                {t('device.preauth.step1')}
              </li>
            </Inline>
            <Inline gap="1.5" align="center" asChild>
              <li className={landingDeviceStepSurfaceClassName}>
                <span className={landingDeviceStepNumClassName}>2</span>
                {t('device.preauth.step2')}
              </li>
            </Inline>
            <Inline gap="1.5" align="center" asChild>
              <li className={landingDeviceStepSurfaceClassName}>
                <span className={landingDeviceStepNumClassName}>3</span>
                {t('device.preauth.step3')}
              </li>
            </Inline>
          </ol>
        </Inline>

        <Button type="button" onClick={signInToCurrentPage}>
          {t('signin.cta')}
        </Button>
      </LandingHero>
      <PublicFooter variant="minimal" />
    </LandingShell>
  )
}

type PublisherChoice =
  | { mode: 'unchosen' | 'create-new' }
  | { mode: 'continue-existing'; clientId: string }

function initialPublisherChoice(clientCount: number): PublisherChoice {
  return { mode: clientCount === 0 ? 'create-new' : 'unchosen' }
}

export function loader({ context }: Route.LoaderArgs) {
  const user = context.get(userContext)
  return {
    signedIn: Boolean(user),
    agentApproval: null,
  }
}

function DeviceCodeAlert({ state }: { state: VerifyState }) {
  const { t } = useT()
  const keys = deviceErrorMessageKeys(state.kind)
  if (!keys) return null
  return (
    <ConsentErrorAlert id={CODE_ALERT_ID} className="max-w-none">
      <strong>{t(keys.title)}</strong>
      <br />
      {t(keys.body)}
    </ConsentErrorAlert>
  )
}

function stateForCode(state: VerifyState, code: string): VerifyState {
  return 'code' in state && state.code !== code ? { kind: 'idle' } : state
}

function decisionInFlight(state: VerifyState): Decision | null {
  return state.kind === 'deciding' ? state.decision : null
}

function DeviceStatus({
  state,
  statusRef,
}: {
  state: VerifyState
  statusRef: React.RefObject<HTMLParagraphElement | null>
}) {
  const { t } = useT()
  const statusKey = deviceStatusKey(state)
  return (
    <ConsentStatusText
      ref={statusRef}
      tabIndex={-1}
      className={cn(
        'max-w-80 empty:my-0',
        focusReturnTargetClassName,
        state.kind === 'deciding' && 'sr-only',
      )}
    >
      {statusKey ? t(statusKey) : null}
    </ConsentStatusText>
  )
}

function deviceStatusKey(state: VerifyState): TKey | null {
  switch (state.kind) {
    case 'checking':
      return 'device.checking'
    case 'deciding':
      return state.decision === 'approved'
        ? 'device.approving'
        : 'device.denying'
    case 'done':
      return state.decision === 'approved' ? 'device.approved' : 'device.denied'
    case 'idle':
    case 'ready':
    case 'already':
    case 'invalid':
    case 'expired':
    case 'not_found':
    case 'unavailable':
      return null
  }
}

function PublisherApprovalFields({
  publisherApproval,
  choice,
  onChoiceChange,
  publisherDuplicate,
}: {
  publisherApproval: Extract<
    Awaited<ReturnType<typeof loadDeviceAgentApproval>>,
    { preset: 'publisher' }
  >
  choice: PublisherChoice
  onChoiceChange: (choice: PublisherChoice) => void
  publisherDuplicate: boolean
}) {
  const { t } = useT()
  return (
    <div className="mt-4 w-full max-w-80 text-left">
      <Stack gap="3">
        <Stack gap="1.5">
          <p id="publisher-name-label" className="text-sm font-medium">
            {t('device.publisher.requestedName')}
          </p>
          <blockquote
            aria-labelledby="publisher-name-label"
            className="border-border bg-muted/30 rounded-md border px-3 py-2 text-sm break-words"
          >
            {publisherApproval.requestedName}
          </blockquote>
          <p className="text-muted-foreground text-sm">
            {t('device.publisher.nameSource')}
          </p>
        </Stack>
        <p id="publisher-capability" className="text-muted-foreground text-sm">
          {t('device.publisher.capability')}
        </p>
        <Field>
          <FieldLabel id="publisher-choice-label">
            {t('device.publisher.choice')}
          </FieldLabel>
          <RadioGroup
            aria-labelledby="publisher-choice-label"
            value={choice.mode === 'unchosen' ? '' : choice.mode}
            onValueChange={(mode) =>
              onChoiceChange(
                mode === 'continue-existing'
                  ? { mode, clientId: '' }
                  : { mode: mode === 'create-new' ? mode : 'unchosen' },
              )
            }
          >
            <Inline gap="2">
              <RadioGroupItem id="publisher-new" value="create-new" />
              <FieldLabel htmlFor="publisher-new">
                {t('device.publisher.new')}
              </FieldLabel>
            </Inline>
            <Inline gap="2">
              <RadioGroupItem
                id="publisher-continue"
                value="continue-existing"
                disabled={publisherApproval.clients.length === 0}
              />
              <FieldLabel htmlFor="publisher-continue">
                {t('device.publisher.continue')}
                {publisherApproval.clients.length === 0
                  ? ` ${t('device.publisher.noneYet')}`
                  : null}
              </FieldLabel>
            </Inline>
          </RadioGroup>
        </Field>
        {choice.mode === 'continue-existing' ? (
          <Field>
            <FieldLabel id="publisher-client-label" htmlFor="publisher-client">
              {t('device.publisher.client')}
            </FieldLabel>
            <select
              id="publisher-client"
              aria-labelledby="publisher-client-label"
              value={choice.clientId}
              onChange={(event) =>
                onChoiceChange({
                  mode: 'continue-existing',
                  clientId: event.target.value,
                })
              }
              className="border-input bg-background rounded-md border px-3 py-2 text-sm"
            >
              <option value="">{t('device.publisher.select')}</option>
              {publisherApproval.clients.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {choice.mode === 'create-new' && publisherDuplicate ? (
          <ConsentErrorAlert>
            {t('device.publisher.duplicate')}
          </ConsentErrorAlert>
        ) : null}
        {publisherApproval.clients.length > 0 &&
        !(choice.mode === 'create-new' && publisherDuplicate) ? (
          <p className="text-muted-foreground text-sm">
            {t('device.publisher.nameHelp')}
          </p>
        ) : null}
      </Stack>
    </div>
  )
}

function DecisionLabel({
  label,
  pendingLabel,
  pending,
}: {
  label: string
  pendingLabel: string
  pending: boolean
}) {
  return (
    <span className="grid">
      <span className={cn('col-start-1 row-start-1', pending && 'invisible')}>
        {label}
      </span>
      <span className={cn('col-start-1 row-start-1', !pending && 'invisible')}>
        {pendingLabel}
      </span>
    </span>
  )
}

const heldButtonClassName = 'aria-disabled:opacity-50'

function DeviceApprovalActions({
  notice,
  unrestricted,
  requiresConfirmation,
  confirmed,
  onConfirm,
  blocker,
  blocked,
  hasProjectConsequence,
  deciding,
  onDecision,
}: {
  notice: boolean
  unrestricted: boolean
  requiresConfirmation: boolean
  confirmed: boolean
  onConfirm: (confirmed: boolean) => void
  blocker: string | null
  blocked: boolean
  hasProjectConsequence: boolean
  deciding: Decision | null
  onDecision: (decision: Decision) => Promise<void>
}) {
  const { t } = useT()
  return (
    <>
      {notice ? (
        <ConsentErrorAlert className="max-w-80">
          {t('device.retry')}
        </ConsentErrorAlert>
      ) : null}
      <DeviceApprovalSafety
        unrestricted={unrestricted}
        requiresConfirmation={requiresConfirmation}
        confirmed={confirmed}
        onConfirm={onConfirm}
      />
      <ConsentActions>
        <Button
          type="button"
          aria-disabled={blocked || deciding !== null || undefined}
          className={heldButtonClassName}
          aria-describedby={[
            'device-approval-warning',
            unrestricted ? 'device-unrestricted-disclosure' : null,
            hasProjectConsequence ? 'agent-project-consequence' : null,
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={() => {
            if (deciding) return
            if (blocked) {
              if (blocker) document.getElementById(blocker)?.focus()
              return
            }
            void onDecision('approved')
          }}
        >
          <DecisionLabel
            label={t('device.approve')}
            pendingLabel={t('device.approving')}
            pending={deciding === 'approved'}
          />
        </Button>
        <Button
          type="button"
          variant="outline"
          aria-disabled={deciding !== null || undefined}
          className={cn(
            heldButtonClassName,
            'aria-disabled:pointer-events-none',
          )}
          onClick={() => {
            if (!deciding) void onDecision('denied')
          }}
        >
          <DecisionLabel
            label={t('device.deny')}
            pendingLabel={t('device.denying')}
            pending={deciding === 'denied'}
          />
        </Button>
      </ConsentActions>
    </>
  )
}

function DeviceApprovalSafety({
  unrestricted,
  requiresConfirmation,
  confirmed,
  onConfirm,
}: {
  unrestricted: boolean
  requiresConfirmation: boolean
  confirmed: boolean
  onConfirm: (confirmed: boolean) => void
}) {
  const { t } = useT()
  return (
    <div className="mt-4 w-full max-w-80 text-left text-sm">
      <Stack gap="3">
        <p id="device-approval-warning" role="note" className="font-medium">
          {t('device.approval_warning')}
        </p>
        {unrestricted ? (
          <p id="device-unrestricted-disclosure">
            {t('device.unrestricted_disclosure')}
          </p>
        ) : null}
        {requiresConfirmation ? (
          <label
            htmlFor="device-code-confirmation"
            className="flex min-h-11 cursor-pointer items-start gap-2 py-2"
          >
            <input
              id="device-code-confirmation"
              type="checkbox"
              checked={confirmed}
              onChange={(event) => onConfirm(event.target.checked)}
              className="accent-primary focus-visible:ring-ring mt-1 size-4 shrink-0 focus-visible:ring-2 focus-visible:ring-offset-2"
            />
            <span>{t('device.code_confirmation')}</span>
          </label>
        ) : null}
      </Stack>
    </div>
  )
}

function useDeviceCodeInput(initialCode: string) {
  const [codeInput, setCodeInput] = useState(() => ({
    sourceQuery: initialCode,
    editedValue: formatDeviceUserCode(initialCode),
    confirmed: false,
  }))
  if (codeInput.sourceQuery !== initialCode) {
    setCodeInput({
      sourceQuery: initialCode,
      editedValue: formatDeviceUserCode(initialCode),
      confirmed: false,
    })
  }
  const userCode =
    codeInput.sourceQuery === initialCode
      ? codeInput.editedValue
      : formatDeviceUserCode(initialCode)
  const initialCleanCode = cleanDeviceUserCode(initialCode).slice(
    0,
    DEVICE_USER_CODE_LENGTH,
  )
  const requiresConfirmation =
    initialCleanCode.length > 0 &&
    cleanDeviceUserCode(userCode).startsWith(initialCleanCode)
  const codeConfirmed =
    codeInput.sourceQuery === initialCode && codeInput.confirmed
  const confirmationMissing = requiresConfirmation && !codeConfirmed
  return {
    userCode,
    requiresConfirmation,
    codeConfirmed,
    confirmationMissing,
    confirmCode: (confirmed: boolean) =>
      setCodeInput({ ...codeInput, confirmed }),
    editCode: (value: string) =>
      setCodeInput({
        sourceQuery: initialCode,
        editedValue: formatDeviceUserCode(value),
        confirmed: false,
      }),
  }
}

export default function Device({ loaderData }: Route.ComponentProps) {
  const { t } = useT()
  const [params] = useSearchParams()
  const initialCode = params.get('user_code') ?? ''
  const {
    userCode,
    requiresConfirmation,
    codeConfirmed,
    confirmationMissing,
    confirmCode,
    editCode,
  } = useDeviceCodeInput(initialCode)
  const [state, dispatch] = useState<VerifyState>({ kind: 'idle' })
  const [verifiedAgentApproval, setVerifiedAgentApproval] = useState<{
    code: string
    approval: Awaited<ReturnType<typeof loadDeviceAgentApproval>>
  } | null>(null)
  const { agentApproval, publisherApproval } = deviceApprovalForCode(
    userCode,
    initialCode,
    verifiedAgentApproval,
    loaderData.agentApproval,
  )
  const [publisherChoice, setPublisherChoice] = useState<PublisherChoice>({
    mode: 'unchosen',
  })
  const { publisherDuplicate, publisherChoiceValid } = publisherChoiceState(
    publisherApproval,
    publisherChoice,
  )
  const [selectedProject, setSelectedProject] =
    useState<ProjectCandidateOption | null>(null)
  const { fixedProject, effectiveProject, effectiveProjectId } =
    deviceProjectSelection(agentApproval, selectedProject)
  const cleanCode = useMemo(() => cleanDeviceUserCode(userCode), [userCode])
  const currentCleanCode = useRef(cleanCode)
  useLayoutEffect(() => {
    currentCleanCode.current = cleanCode
  }, [cleanCode])
  const complete = cleanCode.length === DEVICE_USER_CODE_LENGTH
  const [verifyRequest, setVerifyRequest] = useState(0)
  const codeInputRef = useRef<HTMLInputElement>(null)
  const statusRef = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (!loaderData.signedIn || !complete) {
      dispatch({ kind: 'idle' })
      return
    }
    const verificationCode = cleanCode
    let cancelled = false
    const dispatchIfCurrent = (next: VerifyState) => {
      if (cancelled || currentCleanCode.current !== verificationCode) return
      dispatch(next)
    }
    dispatchIfCurrent({ kind: 'checking', code: verificationCode })
    deviceVerify(verificationCode)
      .then(async (res) => {
        const next = verifyStateFrom(res, verificationCode)
        if (next.kind === 'ready') {
          let verifiedApproval
          try {
            verifiedApproval = await loadDeviceAgentApproval(verificationCode)
          } catch {
            dispatchIfCurrent(await reverifyMissingApproval(verificationCode))
            return
          }
          if (!cancelled && currentCleanCode.current === verificationCode) {
            setVerifiedAgentApproval({
              code: verificationCode,
              approval: verifiedApproval,
            })
            setSelectedProject(null)
            setPublisherChoice(
              initialPublisherChoice(
                verifiedApproval?.preset === 'publisher'
                  ? verifiedApproval.clients.length
                  : 1,
              ),
            )
          }
        }
        dispatchIfCurrent(next)
      })
      .catch(() => {
        dispatchIfCurrent({ kind: 'unavailable', code: verificationCode })
      })
    return () => {
      cancelled = true
    }
  }, [loaderData.signedIn, cleanCode, complete, verifyRequest])

  const approvalSafety = deviceApprovalSafety({
    confirmationMissing,
    agentApproval,
    publisherApproval,
    effectiveProjectId,
    publisherChoiceValid,
    requiresConfirmation,
    fixedProject,
    effectiveProject,
  })
  const approvalBlocked = approvalSafety.blocked
  const blocker = approvalBlocker({
    publisherApproval,
    publisherChoice,
    publisherChoiceValid,
    publisherDuplicate,
    agentApproval,
    effectiveProjectId,
    confirmationMissing,
    showsConfirmation: approvalSafety.requiresConfirmation,
  })

  const settle = (next: VerifyState) => {
    flushSync(() => dispatch(next))
    if (next.kind === 'done') statusRef.current?.focus()
    else if (next.kind !== 'ready') codeInputRef.current?.focus()
  }

  const decide = async (decision: Decision) => {
    if (!complete || state.kind !== 'ready' || state.code !== cleanCode) return
    if (decision === 'approved' && approvalBlocked) return
    const code = cleanCode
    const isCurrent = () => currentCleanCode.current === code
    if (!isCurrent()) return
    dispatch({ kind: 'deciding', code, decision })
    const outcome = await requestDecision({
      decision,
      code,
      publisherApproval,
      publisherChoice,
      projectId: agentApproval ? effectiveProjectId : undefined,
      isCurrent,
    })
    if (outcome.kind === 'stale' || !isCurrent()) return
    if (outcome.kind === 'sign-in') return signInToCurrentPage()
    if (outcome.refreshed) {
      setVerifiedAgentApproval({ code, approval: outcome.refreshed })
      setPublisherChoice(
        initialPublisherChoice(outcome.refreshed.clients.length),
      )
    }
    settle(outcome.next)
  }

  const shownState = stateForCode(state, cleanCode)

  if (!loaderData.signedIn) {
    return <DevicePreAuth initialCode={initialCode} />
  }

  return (
    <LandingShell>
      <LandingHero className="pb-6">
        <FocusedFlowBrand />
        <h1 className={landingTitleClassName}>{t('device.title')}</h1>
        <p className={landingSubClassName}>{t('device.sub')}</p>

        <DeviceCodeForm
          userCode={userCode}
          autoFocus={!initialCode}
          state={shownState}
          complete={complete}
          inputRef={codeInputRef}
          onEdit={editCode}
          onRecheck={() => setVerifyRequest((request) => request + 1)}
        />

        <DeviceStatus state={shownState} statusRef={statusRef} />

        {shownState.kind === 'ready' || shownState.kind === 'deciding' ? (
          <>
            {publisherApproval ? (
              <PublisherApprovalFields
                publisherApproval={publisherApproval}
                choice={publisherChoice}
                onChoiceChange={setPublisherChoice}
                publisherDuplicate={publisherDuplicate}
              />
            ) : null}
            {agentApproval ? (
              <AgentProjectField
                agentApproval={agentApproval}
                fixedProject={fixedProject}
                effectiveProject={effectiveProject}
                selectedProject={selectedProject}
                cleanCode={cleanCode}
                onSelect={setSelectedProject}
              />
            ) : null}
            <DeviceApprovalActions
              notice={shownState.kind === 'ready' && shownState.notice}
              unrestricted={approvalSafety.unrestricted}
              requiresConfirmation={approvalSafety.requiresConfirmation}
              confirmed={codeConfirmed}
              onConfirm={confirmCode}
              blocker={blocker}
              blocked={approvalBlocked}
              hasProjectConsequence={approvalSafety.hasProjectConsequence}
              deciding={decisionInFlight(shownState)}
              onDecision={decide}
            />
          </>
        ) : null}
      </LandingHero>
      <PublicFooter variant="minimal" />
    </LandingShell>
  )
}

function DeviceCodeForm({
  userCode,
  autoFocus,
  state,
  complete,
  inputRef,
  onEdit,
  onRecheck,
}: {
  userCode: string
  autoFocus: boolean
  state: VerifyState
  complete: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  onEdit: (value: string) => void
  onRecheck: () => void
}) {
  const { t } = useT()
  const { form, fields } = useForm(deviceCodeFormSchema, {
    id: 'device-code-form',
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onSubmit(event) {
      event.preventDefault()
      if (deviceErrorMessageKeys(state.kind) || codeNotFound(state)) onRecheck()
    },
  })
  const codeError: TKey | undefined = complete
    ? codeNotFound(state)
      ? 'device.code.notFound'
      : undefined
    : fields.code.errors?.[0]
  const alertShown = deviceErrorMessageKeys(state.kind) !== null
  const codeInvalid =
    codeError !== undefined || (alertShown && state.kind !== 'unavailable')
  return (
    <form
      {...form.props}
      aria-busy={state.kind === 'deciding' || undefined}
      className="w-full max-w-80"
    >
      <Field data-invalid={codeInvalid || undefined}>
        <FieldLabel htmlFor="device-code">{t('device.code_label')}</FieldLabel>
        <Input
          ref={inputRef}
          id="device-code"
          name={fields.code.name}
          value={userCode}
          autoFocus={autoFocus}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          readOnly={state.kind === 'deciding' || state.kind === 'done'}
          onChange={(event) => onEdit(event.target.value)}
          className="h-14 text-center font-mono text-2xl md:text-2xl"
          aria-invalid={codeInvalid || undefined}
          aria-describedby={
            codeError ? CODE_ERROR_ID : alertShown ? CODE_ALERT_ID : undefined
          }
        />
        {codeError ? (
          <FieldError id={CODE_ERROR_ID} className="text-left">
            {t(codeError)}
          </FieldError>
        ) : null}
      </Field>
      <DeviceCodeAlert state={state} />
    </form>
  )
}

type DecisionOutcome =
  | { kind: 'settle'; next: VerifyState; refreshed?: PublisherApproval }
  | { kind: 'sign-in' }
  | { kind: 'stale' }

async function requestDecision({
  decision,
  code,
  publisherApproval,
  publisherChoice,
  projectId,
  isCurrent,
}: {
  decision: Decision
  code: string
  publisherApproval: PublisherApproval | null
  publisherChoice: PublisherChoice
  projectId: string | undefined
  isCurrent: () => boolean
}): Promise<DecisionOutcome> {
  try {
    const res =
      decision === 'denied'
        ? await deviceDeny(code)
        : publisherApproval
          ? await deviceApprove(
              code,
              undefined,
              publisherChoice.mode === 'continue-existing'
                ? {
                    mode: 'continue-existing',
                    client_id: publisherChoice.clientId,
                  }
                : { mode: 'create-new' },
            )
          : await deviceApprove(code, projectId)
    if (!isCurrent()) return { kind: 'stale' }
    const status = errorStatusOf(res)
    if (status === null)
      return { kind: 'settle', next: { kind: 'done', code, decision } }
    if (status === 401) return { kind: 'sign-in' }
    if (
      publisherApproval &&
      (status === 400 || status === 403 || status === 410)
    )
      return await refreshPublisherApproval(code, isCurrent)
    if (status === 400 || status === 403)
      return { kind: 'settle', next: { kind: 'already', code } }
    return { kind: 'settle', next: { kind: 'ready', code, notice: true } }
  } catch {
    return {
      kind: 'settle',
      next: publisherApproval
        ? { kind: 'unavailable', code }
        : { kind: 'ready', code, notice: true },
    }
  }
}

async function refreshPublisherApproval(
  code: string,
  isCurrent: () => boolean,
): Promise<DecisionOutcome> {
  const verified = verifyStateFrom(await deviceVerify(code), code)
  if (!isCurrent()) return { kind: 'stale' }
  if (verified.kind !== 'ready') return { kind: 'settle', next: verified }
  let refreshed
  try {
    refreshed = await loadDeviceAgentApproval(code)
  } catch {
    return { kind: 'settle', next: await reverifyMissingApproval(code) }
  }
  if (!isCurrent()) return { kind: 'stale' }
  if (refreshed?.preset !== 'publisher')
    return { kind: 'settle', next: await reverifyMissingApproval(code) }
  return {
    kind: 'settle',
    next: { kind: 'ready', code, notice: true },
    refreshed,
  }
}

function codeNotFound(state: VerifyState) {
  return state.kind === 'invalid' || state.kind === 'not_found'
}

function approvalBlocker({
  publisherApproval,
  publisherChoice,
  publisherChoiceValid,
  publisherDuplicate,
  agentApproval,
  effectiveProjectId,
  confirmationMissing,
  showsConfirmation,
}: {
  publisherApproval: PublisherApproval | null
  publisherChoice: PublisherChoice
  publisherChoiceValid: boolean
  publisherDuplicate: boolean
  agentApproval: AgentApproval | null
  effectiveProjectId: string
  confirmationMissing: boolean
  showsConfirmation: boolean
}): string | null {
  if (publisherApproval && !publisherChoiceValid) {
    if (publisherChoice.mode === 'continue-existing') return 'publisher-client'
    return publisherDuplicate && publisherApproval.clients.length > 0
      ? 'publisher-continue'
      : 'publisher-new'
  }
  if (agentApproval && !effectiveProjectId) {
    return agentApproval.projectSelector ? null : 'agent-project'
  }
  return confirmationMissing && showsConfirmation
    ? 'device-code-confirmation'
    : null
}

async function reverifyMissingApproval(code: string): Promise<VerifyState> {
  try {
    const next = verifyStateFrom(await deviceVerify(code), code)
    if (next.kind !== 'ready') return next
  } catch {
    // Neither a missing context nor a failed status read establishes expiration.
  }
  return { kind: 'unavailable', code }
}

export function verifyStateFrom(
  res: unknown,
  verificationCode: string,
): VerifyState {
  const statusCode = errorStatusOf(res)
  if (statusCode === 410 || errorCodeOf(res) === 'expired_token')
    return { kind: 'expired', code: verificationCode }
  if (statusCode === 404) return { kind: 'not_found', code: verificationCode }
  if (statusCode !== null)
    return {
      kind: statusCode === 400 ? 'invalid' : 'unavailable',
      code: verificationCode,
    }
  const data = (res as { data?: unknown } | null)?.data
  const status =
    data && typeof data === 'object' && 'status' in data
      ? String((data as Record<string, unknown>).status)
      : 'pending'
  if (status === 'approved')
    return { kind: 'done', code: verificationCode, decision: 'approved' }
  if (status === 'denied')
    return { kind: 'done', code: verificationCode, decision: 'denied' }
  if (status === 'expired') return { kind: 'expired', code: verificationCode }
  if (status === 'used' || status === 'already_handled')
    return { kind: 'already', code: verificationCode }
  return { kind: 'ready', code: verificationCode, notice: false }
}

function deviceErrorMessageKeys(
  kind: VerifyState['kind'],
): DeviceMessageKeys | null {
  switch (kind) {
    case 'unavailable':
      return {
        title: 'device.unavailable.title',
        body: 'device.unavailable.body',
      }
    case 'expired':
      return { title: 'device.expired.title', body: 'device.expired.body' }
    case 'already':
      return {
        title: 'device.already_handled.title',
        body: 'device.already_handled.body',
      }
    case 'invalid':
    case 'not_found':
    case 'idle':
    case 'checking':
    case 'ready':
    case 'deciding':
    case 'done':
      return null
  }
}

function errorStatusOf(res: unknown): number | null {
  const error = (res as { error?: unknown } | null)?.error
  if (!error || typeof error !== 'object') return null
  const status = (error as Record<string, unknown>).status
  return typeof status === 'number' ? status : 0
}

function errorCodeOf(res: unknown): unknown {
  const error = (res as { error?: unknown } | null)?.error
  return error && typeof error === 'object'
    ? (error as Record<string, unknown>).error
    : undefined
}

type DeviceApproval = Awaited<ReturnType<typeof loadDeviceAgentApproval>>
type AgentApproval = Extract<DeviceApproval, { preset: 'agent' }>
type PublisherApproval = Extract<DeviceApproval, { preset: 'publisher' }>

function deviceApprovalForCode(
  userCode: string,
  initialCode: string,
  verifiedAgentApproval: { code: string; approval: DeviceApproval } | null,
  initialApproval: DeviceApproval,
) {
  const initialCleanCode = cleanDeviceUserCode(initialCode)
  const approval =
    verifiedAgentApproval?.code === cleanDeviceUserCode(userCode)
      ? verifiedAgentApproval.approval
      : cleanDeviceUserCode(userCode) === initialCleanCode
        ? initialApproval
        : null
  const agentApproval = approval?.preset === 'agent' ? approval : null
  const publisherApproval = approval?.preset === 'publisher' ? approval : null
  return { agentApproval, publisherApproval }
}

function publisherChoiceState(
  publisherApproval: PublisherApproval | null,
  choice: PublisherChoice,
) {
  const publisherDuplicate =
    publisherApproval?.clients.some(
      (client) => client.name === publisherApproval.requestedName,
    ) ?? false
  const publisherChoiceValid =
    choice.mode === 'create-new'
      ? !publisherDuplicate
      : choice.mode === 'continue-existing' &&
        Boolean(
          publisherApproval?.clients.some(
            (client) => client.id === choice.clientId,
          ),
        )
  return { publisherDuplicate, publisherChoiceValid }
}

function AgentProjectField({
  agentApproval,
  fixedProject,
  effectiveProject,
  selectedProject,
  cleanCode,
  onSelect,
}: {
  agentApproval: AgentApproval
  fixedProject: ProjectCandidateOption | null
  effectiveProject: ProjectCandidateOption | null
  selectedProject: ProjectCandidateOption | null
  cleanCode: string
  onSelect: (project: ProjectCandidateOption | null) => void
}) {
  const { t } = useT()
  return (
    <Field className="mt-4 max-w-80">
      <FieldLabel
        id="agent-project-label"
        onClick={() => document.getElementById('agent-project')?.focus()}
      >
        {t('device.agent_project')}
      </FieldLabel>
      {agentApproval.projectSelector ? (
        fixedProject ? (
          <div
            id="agent-project"
            aria-labelledby="agent-project-label"
            className="border-border bg-muted/30 rounded-md border px-3 py-2 text-sm"
          >
            {fixedProject.name}
          </div>
        ) : (
          <ConsentErrorAlert id="agent-project">
            {t('device.agent_project_unavailable')}
          </ConsentErrorAlert>
        )
      ) : (
        <ProjectCandidatePicker
          id="agent-project"
          ariaLabelledBy="agent-project-label"
          purpose="agent-approval"
          userCode={cleanCode}
          value={selectedProject}
          onChange={onSelect}
        />
      )}
      {effectiveProject ? (
        <p
          id="agent-project-consequence"
          className="text-muted-foreground text-sm"
        >
          {t('device.agent_project_consequence', {
            project: effectiveProject.name,
          })}
        </p>
      ) : null}
    </Field>
  )
}

function deviceApprovalSafety({
  confirmationMissing,
  agentApproval,
  publisherApproval,
  effectiveProjectId,
  publisherChoiceValid,
  requiresConfirmation,
  fixedProject,
  effectiveProject,
}: {
  confirmationMissing: boolean
  agentApproval: AgentApproval | null
  publisherApproval: PublisherApproval | null
  effectiveProjectId: string
  publisherChoiceValid: boolean
  requiresConfirmation: boolean
  fixedProject: ProjectCandidateOption | null
  effectiveProject: ProjectCandidateOption | null
}) {
  return {
    blocked:
      confirmationMissing ||
      (agentApproval !== null && !effectiveProjectId) ||
      (publisherApproval !== null && !publisherChoiceValid),
    unrestricted: !agentApproval && !publisherApproval,
    requiresConfirmation:
      requiresConfirmation &&
      !(agentApproval?.projectSelector && !fixedProject),
    hasProjectConsequence: Boolean(agentApproval && effectiveProject),
  }
}

function deviceProjectSelection(
  agentApproval: AgentApproval | null,
  selectedProject: ProjectCandidateOption | null,
) {
  const fixedProject = agentApproval?.fixedProject ?? null
  const effectiveProject = agentApproval?.projectSelector
    ? fixedProject
    : selectedProject
  const effectiveProjectId = effectiveProject?.id ?? ''
  return { fixedProject, effectiveProject, effectiveProjectId }
}

export const meta = pageTitleMeta('device.title')
