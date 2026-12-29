import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useSearchParams } from 'react-router'
import { CheckCircleIcon, ProhibitIcon } from '@phosphor-icons/react'
import { PublicFooter } from '~/components/app/public-footer'
import {
  DeviceAccount,
  DeviceOtherAccount,
} from '~/components/app/device-account'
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
import { Alert, AlertDescription, AlertTitle } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { Field, FieldError, FieldLabel } from '@artifactshare/ui/field'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { Input } from '@artifactshare/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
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
  readPastedDeviceCode,
  type PastedDeviceCode,
} from '~/lib/device-code-form'
import { useForm } from '~/lib/forms'
import { userContext } from '~/middleware/context'
import { cn } from '@artifactshare/ui/utils'
import type { TKey } from '~/i18n/messages'
import type { Route } from './+types/device'
import { pageTitleMeta } from '~/lib/page-title'
import { describedBy } from '~/lib/described-by'
type Decision = 'approved' | 'denied'

type Problem = 'already' | 'invalid' | 'expired' | 'not_found' | 'unavailable'
type Settled =
  | { kind: 'done'; code: string; decision: Decision; focused?: true }
  | { kind: Problem; code: string; focused?: true }

type VerifyState =
  | { kind: 'idle' }
  | { kind: 'checking'; code: string }
  | { kind: 'ready'; code: string; notice: boolean }
  | { kind: 'deciding'; code: string; decision: Decision }
  | Settled

const CODE_ERROR_ID = 'device-code-error'
const CODE_ALERT_ID = 'device-code-alert'
const RESULT_BODY_ID = 'device-result-body'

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

export function loader({ context, request }: Route.LoaderArgs) {
  const user = context.get(userContext)
  const expected = new URL(request.url).searchParams.get('account')
  return {
    signedIn: Boolean(user),
    account: user && { email: user.email, workspace: user.hd },
    isOtherAccount: Boolean(user && expected && expected !== user.id),
    agentApproval: null,
  }
}

type BlockedField =
  | 'publisher-choice'
  | 'publisher-client'
  | 'agent-project'
  | 'agent-project-unavailable'
  | 'confirmation'

type Blocker = {
  field: BlockedField
  focus: string | null
  problem: TKey
  always: boolean
}

const BLOCKER_ERROR_ID: Record<BlockedField, string> = {
  'publisher-choice': 'publisher-choice-error',
  'publisher-client': 'publisher-client-error',
  'agent-project': 'agent-project-error',
  'agent-project-unavailable': 'agent-project-error',
  confirmation: 'device-code-confirmation-error',
}

function problemFor(reason: Blocker | null, field: BlockedField) {
  return reason?.field === field ? reason.problem : null
}

function DeviceCodeAlert({
  state,
  onRetry,
}: {
  state: VerifyState
  onRetry: () => void
}) {
  const { t } = useT()
  const keys = deviceErrorMessageKeys(state.kind)
  if (!keys) return null
  return (
    <>
      <Alert
        variant="destructive"
        id={CODE_ALERT_ID}
        role={undefined}
        className="mt-2 mb-1"
      >
        <AlertTitle>{t(keys.title)}</AlertTitle>
        <AlertDescription>{t(keys.body)}</AlertDescription>
      </Alert>
      {state.kind === 'unavailable' ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2 flex w-fit max-sm:min-h-11"
          aria-describedby={CODE_ALERT_ID}
          onClick={onRetry}
        >
          {t('device.unavailable.retry')}
        </Button>
      ) : null}
    </>
  )
}

function stateForCode(state: VerifyState, code: string): VerifyState {
  return 'code' in state && state.code !== code ? { kind: 'idle' } : state
}

function decisionInFlight(state: VerifyState): Decision | null {
  return state.kind === 'deciding' ? state.decision : null
}

function isProblem(
  state: VerifyState,
): state is Extract<Settled, { kind: Problem }> {
  return deviceErrorMessageKeys(state.kind) !== null || codeNotFound(state)
}

function withFocus(state: VerifyState): VerifyState {
  return state.kind === 'done' || isProblem(state)
    ? { ...state, focused: true }
    : state
}

function resultTitleKey(decision: Decision): TKey {
  return decision === 'approved'
    ? 'device.result.approved'
    : 'device.result.denied'
}

function DeviceStatus({
  state,
  codeProblem,
}: {
  state: VerifyState
  codeProblem: number
}) {
  const { t } = useT()
  return (
    <ConsentStatusText
      className={cn(
        'max-w-80 empty:my-0',
        state.kind !== 'checking' && 'sr-only',
      )}
    >
      {deviceAnnouncement(state, codeProblem, t)}
    </ConsentStatusText>
  )
}

function deviceAnnouncement(
  state: VerifyState,
  codeProblem: number,
  t: ReturnType<typeof useT>['t'],
): string | null {
  switch (state.kind) {
    case 'idle':
      return codeProblem > 0
        ? `${t('device.code.incomplete')}${codeProblem % 2 === 0 ? ' ' : ''}`
        : null
    case 'checking':
      return t('device.checking')
    case 'ready':
      return t(state.notice ? 'device.retry' : 'device.ready')
    case 'deciding':
      return t(
        state.decision === 'approved' ? 'device.approving' : 'device.denying',
      )
    case 'done':
      return state.focused
        ? null
        : `${t(resultTitleKey(state.decision))} ${t('device.result.body')}`
    case 'already':
    case 'expired':
    case 'invalid':
    case 'not_found':
    case 'unavailable':
      return state.focused ? null : problemText(state.kind, t)
  }
}

function problemText(kind: Problem, t: ReturnType<typeof useT>['t']) {
  const keys = deviceErrorMessageKeys(kind)
  return keys ? `${t(keys.title)} ${t(keys.body)}` : t('device.code.notFound')
}

function DeviceResult({
  decision,
  resultRef,
  onStartOver,
}: {
  decision: Decision
  resultRef: React.RefObject<HTMLHeadingElement | null>
  onStartOver: () => void
}) {
  const { t } = useT()
  const Icon = decision === 'approved' ? CheckCircleIcon : ProhibitIcon
  return (
    <div className="mt-6 w-full max-w-80 text-left">
      <Stack gap="3" align="start">
        <Inline gap="2" align="center">
          <Icon
            aria-hidden
            className={cn(
              'size-5 shrink-0',
              decision === 'approved'
                ? 'text-success'
                : 'text-muted-foreground',
            )}
          />
          <h2
            ref={resultRef}
            tabIndex={-1}
            aria-describedby={RESULT_BODY_ID}
            className={cn(
              'text-foreground m-0 text-lg font-semibold',
              focusReturnTargetClassName,
            )}
          >
            {t(resultTitleKey(decision))}
          </h2>
        </Inline>
        <p id={RESULT_BODY_ID} className="text-muted-foreground m-0 text-sm">
          {t('device.result.body')}
        </p>
        <Button type="button" variant="outline" onClick={onStartOver}>
          {t('device.approveAnother')}
        </Button>
      </Stack>
    </div>
  )
}

function PublisherApprovalFields({
  publisherApproval,
  choice,
  onChoiceChange,
  publisherDuplicate,
  reason,
  disabled,
}: {
  publisherApproval: PublisherApproval
  choice: PublisherChoice
  onChoiceChange: (choice: PublisherChoice) => void
  publisherDuplicate: boolean
  reason: Blocker | null
  disabled: boolean
}) {
  const { t } = useT()
  const choiceProblem = problemFor(reason, 'publisher-choice')
  const choiceErrorId = choiceProblem
    ? BLOCKER_ERROR_ID['publisher-choice']
    : undefined
  const hasClients = publisherApproval.clients.length > 0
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
            aria-describedby={choiceErrorId}
            aria-invalid={choiceProblem ? true : undefined}
            disabled={disabled}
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
              <RadioGroupItem
                id="publisher-new"
                value="create-new"
                aria-describedby={choiceErrorId}
              />
              <FieldLabel htmlFor="publisher-new">
                {t('device.publisher.new')}
              </FieldLabel>
            </Inline>
            <Inline gap="2">
              <RadioGroupItem
                id="publisher-continue"
                value="continue-existing"
                disabled={!hasClients}
                aria-describedby={choiceErrorId}
              />
              <FieldLabel htmlFor="publisher-continue">
                {t('device.publisher.continue')}
                {hasClients ? null : ` ${t('device.publisher.noneYet')}`}
              </FieldLabel>
            </Inline>
          </RadioGroup>
          {choiceProblem ? (
            <FieldError
              id={choiceErrorId}
              announce={choiceProblem === 'device.publisher.duplicate'}
            >
              {t(choiceProblem)}
            </FieldError>
          ) : null}
        </Field>
        {choice.mode === 'continue-existing' ? (
          <PublisherClientField
            clients={publisherApproval.clients}
            clientId={choice.clientId}
            problem={problemFor(reason, 'publisher-client')}
            disabled={disabled}
            onChange={(clientId) =>
              onChoiceChange({ mode: 'continue-existing', clientId })
            }
          />
        ) : null}
        {hasClients && !(choice.mode === 'create-new' && publisherDuplicate) ? (
          <p className="text-muted-foreground text-sm">
            {t('device.publisher.nameHelp')}
          </p>
        ) : null}
      </Stack>
    </div>
  )
}

function PublisherClientField({
  clients,
  clientId,
  problem,
  disabled,
  onChange,
}: {
  clients: PublisherApproval['clients']
  clientId: string
  problem: TKey | null
  disabled: boolean
  onChange: (clientId: string) => void
}) {
  const { t } = useT()
  const errorId = problem ? BLOCKER_ERROR_ID['publisher-client'] : undefined
  return (
    <Field data-invalid={problem ? true : undefined}>
      <FieldLabel id="publisher-client-label" htmlFor="publisher-client">
        {t('device.publisher.client')}
      </FieldLabel>
      <Select value={clientId} disabled={disabled} onValueChange={onChange}>
        <SelectTrigger
          id="publisher-client"
          aria-labelledby="publisher-client-label"
          aria-describedby={errorId}
          aria-invalid={problem ? true : undefined}
          className="w-full"
        >
          <SelectValue placeholder={t('device.publisher.select')} />
        </SelectTrigger>
        <SelectContent>
          {clients.map((client) => (
            <SelectItem key={client.id} value={client.id}>
              {client.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {problem ? (
        <FieldError id={errorId} announce={false}>
          {t(problem)}
        </FieldError>
      ) : null}
    </Field>
  )
}

const heldButtonClassName =
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50'

function DeviceApprovalActions({
  notice,
  unrestricted,
  requiresConfirmation,
  confirmed,
  onConfirm,
  reason,
  blocked,
  hasProjectConsequence,
  deciding,
  onHold,
  onDecision,
}: {
  notice: boolean
  unrestricted: boolean
  requiresConfirmation: boolean
  confirmed: boolean
  onConfirm: (confirmed: boolean) => void
  reason: Blocker | null
  blocked: boolean
  hasProjectConsequence: boolean
  deciding: Decision | null
  onHold: () => void
  onDecision: (decision: Decision) => Promise<void>
}) {
  const { t } = useT()
  return (
    <>
      {notice ? (
        <Alert variant="destructive" role={undefined} className="mt-4 max-w-80">
          <AlertDescription>{t('device.retry')}</AlertDescription>
        </Alert>
      ) : null}
      <DeviceApprovalSafety
        unrestricted={unrestricted}
        requiresConfirmation={requiresConfirmation}
        confirmed={confirmed}
        onConfirm={onConfirm}
        problem={problemFor(reason, 'confirmation')}
        disabled={deciding !== null}
      />
      <ConsentActions className="w-full max-w-80">
        <Button
          type="button"
          aria-disabled={blocked || deciding !== null || undefined}
          className={heldButtonClassName}
          aria-describedby={describedBy(
            'device-approval-warning',
            unrestricted && 'device-unrestricted-disclosure',
            hasProjectConsequence && 'agent-project-consequence',
            reason && BLOCKER_ERROR_ID[reason.field],
          )}
          onClick={() => {
            if (deciding) return
            if (blocked) return onHold()
            void onDecision('approved')
          }}
          pending={deciding === 'approved'}
          pendingLabel={t('device.approving')}
        >
          {t('device.approve')}
        </Button>
        <Button
          type="button"
          variant="outline"
          aria-disabled={deciding !== null || undefined}
          className={heldButtonClassName}
          onClick={() => {
            if (!deciding) void onDecision('denied')
          }}
          pending={deciding === 'denied'}
          pendingLabel={t('device.denying')}
        >
          {t('device.deny')}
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
  problem,
  disabled,
}: {
  unrestricted: boolean
  requiresConfirmation: boolean
  confirmed: boolean
  onConfirm: (confirmed: boolean) => void
  problem: TKey | null
  disabled: boolean
}) {
  const { t } = useT()
  const errorId = problem ? BLOCKER_ERROR_ID.confirmation : undefined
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
          <div>
            <label
              htmlFor="device-code-confirmation"
              className="flex min-h-11 cursor-pointer items-start gap-2 py-2"
            >
              <Checkbox
                id="device-code-confirmation"
                checked={confirmed}
                disabled={disabled}
                aria-invalid={problem ? true : undefined}
                aria-describedby={errorId}
                onCheckedChange={(checked) => onConfirm(checked === true)}
                className="mt-0.5"
              />
              <span>{t('device.code_confirmation')}</span>
            </label>
            {problem ? (
              <FieldError id={errorId} announce={false}>
                {t(problem)}
              </FieldError>
            ) : null}
          </div>
        ) : null}
      </Stack>
    </div>
  )
}

type CodeEntry = { value: string; linkCode: string; confirmed: boolean }

function entryFromQuery(query: string): CodeEntry {
  return {
    value: formatDeviceUserCode(query),
    linkCode: cleanDeviceUserCode(query).slice(0, DEVICE_USER_CODE_LENGTH),
    confirmed: false,
  }
}

function useDeviceCodeInput(initialCode: string) {
  const [stored, setStored] = useState(() => ({
    sourceQuery: initialCode,
    ...entryFromQuery(initialCode),
  }))
  if (stored.sourceQuery !== initialCode) {
    setStored({ sourceQuery: initialCode, ...entryFromQuery(initialCode) })
  }
  const entry =
    stored.sourceQuery === initialCode
      ? stored
      : { sourceQuery: initialCode, ...entryFromQuery(initialCode) }
  const requiresConfirmation =
    entry.linkCode.length > 0 &&
    cleanDeviceUserCode(entry.value).startsWith(entry.linkCode)
  return {
    userCode: entry.value,
    requiresConfirmation,
    codeConfirmed: entry.confirmed,
    confirmationMissing: requiresConfirmation && !entry.confirmed,
    confirmCode: (confirmed: boolean) => setStored({ ...entry, confirmed }),
    editCode: (value: string) =>
      setStored({
        ...entry,
        value: formatDeviceUserCode(value),
        confirmed: false,
      }),
    pasteCode: ({ code, fromLink }: PastedDeviceCode) =>
      setStored({
        ...entry,
        value: formatDeviceUserCode(code),
        linkCode: fromLink ? code : entry.linkCode,
        confirmed: false,
      }),
    clearCode: () =>
      setStored({ ...entry, value: '', linkCode: '', confirmed: false }),
  }
}

export default function Device({ loaderData }: Route.ComponentProps) {
  const [params] = useSearchParams()
  const initialCode = params.get('user_code') ?? ''
  const { account, isOtherAccount } = loaderData

  if (!loaderData.signedIn) {
    return <DevicePreAuth initialCode={initialCode} />
  }
  if (account && isOtherAccount) return <DeviceOtherAccount account={account} />
  return (
    <DeviceApproval
      initialCode={initialCode}
      account={account}
      loadedApproval={loaderData.agentApproval}
    />
  )
}

function DeviceApproval({
  initialCode,
  account,
  loadedApproval,
}: {
  initialCode: string
  account: Route.ComponentProps['loaderData']['account']
  loadedApproval: Route.ComponentProps['loaderData']['agentApproval']
}) {
  const { t } = useT()
  const codeEntry = useDeviceCodeInput(initialCode)
  const { userCode, requiresConfirmation, confirmationMissing } = codeEntry
  const [state, dispatch] = useState<VerifyState>({ kind: 'idle' })
  const [codeProblem, setCodeProblem] = useState(0)
  const [heldCode, setHeldCode] = useState<string | null>(null)
  const [verifiedAgentApproval, setVerifiedAgentApproval] = useState<{
    code: string
    approval: Awaited<ReturnType<typeof loadDeviceAgentApproval>>
  } | null>(null)
  const { agentApproval, publisherApproval } = deviceApprovalForCode(
    userCode,
    initialCode,
    verifiedAgentApproval,
    loadedApproval,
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
  const resultRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (!complete) {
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
  }, [cleanCode, complete, verifyRequest])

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
  const reason =
    blocker && (blocker.always || heldCode === cleanCode) ? blocker : null

  const settle = (next: VerifyState) => {
    const focusMoves = next.kind !== 'ready'
    flushSync(() => dispatch(focusMoves ? withFocus(next) : next))
    if (next.kind === 'done') resultRef.current?.focus()
    else if (focusMoves) codeInputRef.current?.focus()
  }

  const decide = async (decision: Decision) => {
    if (!complete || state.kind !== 'ready' || state.code !== cleanCode) return
    if (decision === 'approved' && approvalSafety.blocked) return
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

  const holdApproval = () => {
    flushSync(() => setHeldCode(cleanCode))
    if (blocker?.focus) document.getElementById(blocker.focus)?.focus()
  }

  const startOver = () => {
    flushSync(() => {
      codeEntry.clearCode()
      setCodeProblem(0)
      setHeldCode(null)
      setSelectedProject(null)
      setVerifiedAgentApproval(null)
      dispatch({ kind: 'idle' })
    })
    codeInputRef.current?.focus()
  }

  const shownState = stateForCode(state, cleanCode)
  const deciding = decisionInFlight(shownState)
  return (
    <LandingShell>
      <LandingHero className="pb-6">
        <FocusedFlowBrand />
        <h1 className={landingTitleClassName}>{t('device.title')}</h1>
        <p className={landingSubClassName}>
          {t(requiresConfirmation ? 'device.subPrefilled' : 'device.sub')}
        </p>
        {account && shownState.kind !== 'done' ? (
          <DeviceAccount
            account={account}
            disabled={shownState.kind === 'deciding'}
          />
        ) : null}

        <DeviceCodeForm
          userCode={userCode}
          autoFocus={!initialCode}
          state={shownState}
          complete={complete}
          codeProblem={codeProblem > 0}
          inputRef={codeInputRef}
          onEdit={(value) => {
            setCodeProblem(0)
            codeEntry.editCode(value)
          }}
          onPaste={(pasted) => {
            setCodeProblem((count) => (pasted.code ? 0 : count + 1))
            codeEntry.pasteCode(pasted)
          }}
          onIncomplete={() => setCodeProblem((count) => count + 1)}
          onRecheck={() => setVerifyRequest((request) => request + 1)}
          onRetry={() => {
            codeInputRef.current?.focus()
            setVerifyRequest((request) => request + 1)
          }}
        />

        <DeviceStatus state={shownState} codeProblem={codeProblem} />

        {shownState.kind === 'done' ? (
          <DeviceResult
            decision={shownState.decision}
            resultRef={resultRef}
            onStartOver={startOver}
          />
        ) : null}

        {shownState.kind === 'ready' || shownState.kind === 'deciding' ? (
          <>
            {publisherApproval ? (
              <PublisherApprovalFields
                publisherApproval={publisherApproval}
                choice={publisherChoice}
                onChoiceChange={setPublisherChoice}
                publisherDuplicate={publisherDuplicate}
                reason={reason}
                disabled={deciding !== null}
              />
            ) : null}
            {agentApproval ? (
              <AgentProjectField
                agentApproval={agentApproval}
                fixedProject={fixedProject}
                effectiveProject={effectiveProject}
                selectedProject={selectedProject}
                cleanCode={cleanCode}
                problem={problemFor(reason, 'agent-project')}
                disabled={deciding !== null}
                onSelect={setSelectedProject}
              />
            ) : null}
            <DeviceApprovalActions
              notice={shownState.kind === 'ready' && shownState.notice}
              unrestricted={approvalSafety.unrestricted}
              requiresConfirmation={approvalSafety.requiresConfirmation}
              confirmed={codeEntry.codeConfirmed}
              onConfirm={codeEntry.confirmCode}
              reason={reason}
              blocked={approvalSafety.blocked}
              hasProjectConsequence={approvalSafety.hasProjectConsequence}
              deciding={deciding}
              onHold={holdApproval}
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
  codeProblem,
  inputRef,
  onEdit,
  onPaste,
  onIncomplete,
  onRecheck,
  onRetry,
}: {
  userCode: string
  autoFocus: boolean
  state: VerifyState
  complete: boolean
  codeProblem: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  onEdit: (value: string) => void
  onPaste: (pasted: PastedDeviceCode) => void
  onIncomplete: () => void
  onRecheck: () => void
  onRetry: () => void
}) {
  const { t } = useT()
  const { form, fields } = useForm(deviceCodeFormSchema, {
    id: 'device-code-form',
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onSubmit',
    onError({ intent }) {
      if (intent?.type === 'submit') onIncomplete()
    },
    onSubmit(event) {
      event.preventDefault()
      if (isProblem(state)) onRecheck()
    },
  })
  const codeError: TKey | undefined = complete
    ? codeNotFound(state)
      ? 'device.code.notFound'
      : undefined
    : codeProblem
      ? 'device.code.incomplete'
      : undefined
  const alertShown = deviceErrorMessageKeys(state.kind) !== null
  const readOnly = state.kind === 'deciding' || state.kind === 'done'
  return (
    <form
      {...form.props}
      aria-busy={state.kind === 'deciding' || undefined}
      className="w-full max-w-80"
    >
      <Field data-invalid={codeError ? true : undefined}>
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
          readOnly={readOnly}
          onChange={(event) => {
            const value = event.target.value
            const pasted = value.includes('://')
              ? readPastedDeviceCode(value)
              : null
            if (pasted) onPaste(pasted)
            else onEdit(value)
          }}
          onPaste={(event) => {
            if (readOnly) return
            const pasted = readPastedDeviceCode(
              event.clipboardData.getData('text'),
            )
            if (!pasted) return
            event.preventDefault()
            onPaste(pasted)
          }}
          className="h-14 text-center font-mono text-2xl md:text-2xl"
          aria-invalid={codeError ? true : undefined}
          aria-describedby={
            codeError ? CODE_ERROR_ID : alertShown ? CODE_ALERT_ID : undefined
          }
        />
        {codeError ? (
          <FieldError id={CODE_ERROR_ID} announce={false} className="text-left">
            {t(codeError)}
          </FieldError>
        ) : null}
      </Field>
      <DeviceCodeAlert state={state} onRetry={onRetry} />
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
    if (status === 410 || errorCodeOf(res) === 'expired_token')
      return { kind: 'settle', next: { kind: 'expired', code } }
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
}): Blocker | null {
  if (publisherApproval && !publisherChoiceValid)
    return publisherBlocker(publisherChoice, publisherDuplicate)
  if (agentApproval && !effectiveProjectId) {
    return agentApproval.projectSelector
      ? {
          field: 'agent-project-unavailable',
          focus: null,
          problem: 'device.agent_project_unavailable',
          always: true,
        }
      : {
          field: 'agent-project',
          focus: 'agent-project',
          problem: 'device.agent_project_required',
          always: false,
        }
  }
  return confirmationMissing && showsConfirmation
    ? {
        field: 'confirmation',
        focus: 'device-code-confirmation',
        problem: 'device.code_confirmation_required',
        always: false,
      }
    : null
}

function publisherBlocker(
  choice: PublisherChoice,
  duplicate: boolean,
): Blocker {
  if (choice.mode === 'continue-existing')
    return {
      field: 'publisher-client',
      focus: 'publisher-client',
      problem: 'device.publisher.clientRequired',
      always: false,
    }
  const duplicateChosen = choice.mode === 'create-new' && duplicate
  return {
    field: 'publisher-choice',
    focus: duplicate ? 'publisher-continue' : 'publisher-new',
    problem: duplicateChosen
      ? 'device.publisher.duplicate'
      : 'device.publisher.choiceRequired',
    always: duplicateChosen,
  }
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
  problem,
  disabled,
  onSelect,
}: {
  agentApproval: AgentApproval
  fixedProject: ProjectCandidateOption | null
  effectiveProject: ProjectCandidateOption | null
  selectedProject: ProjectCandidateOption | null
  cleanCode: string
  problem: TKey | null
  disabled: boolean
  onSelect: (project: ProjectCandidateOption | null) => void
}) {
  const { t } = useT()
  const errorId = BLOCKER_ERROR_ID['agent-project']
  return (
    <Field className="mt-4 max-w-80">
      <FieldLabel
        id="agent-project-label"
        htmlFor={agentApproval.projectSelector ? undefined : 'agent-project'}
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
          <ConsentErrorAlert id={errorId}>
            {t('device.agent_project_unavailable')}
          </ConsentErrorAlert>
        )
      ) : (
        <ProjectCandidatePicker
          id="agent-project"
          ariaLabelledBy="agent-project-label"
          ariaDescribedBy={problem ? errorId : undefined}
          invalid={problem ? true : undefined}
          disabled={disabled}
          purpose="agent-approval"
          userCode={cleanCode}
          value={selectedProject}
          onChange={onSelect}
        />
      )}
      {problem ? (
        <FieldError id={errorId} announce={false}>
          {t(problem)}
        </FieldError>
      ) : null}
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
