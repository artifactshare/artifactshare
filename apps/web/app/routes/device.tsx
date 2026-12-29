import {
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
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
  ConsentDetailList,
  ConsentDetailTerm,
  ConsentDetailValue,
  ConsentScopeList,
  ConsentStatusText,
} from '~/components/app/consent-panel'
import { FocusedFlowBrand } from '~/components/app/focused-flow-brand'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import { LandingHero, LandingShell } from '~/components/app/landing-shell'
import { Stack } from '~/components/layout/stack'
import {
  landingDeviceCodeCardSurfaceClassName,
  landingDeviceCodeClassName,
  landingDeviceCodeLabelClassName,
  landingSubClassName,
  landingTitleClassName,
} from '~/components/app/landing-styles'
import { Alert, AlertDescription, AlertTitle } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'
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
              {t('device.code_label')}
            </span>
            <span className={landingDeviceCodeClassName}>{displayCode}</span>
          </Stack>
        )}

        <Button
          type="button"
          className="max-sm:min-h-11"
          onClick={signInToCurrentPage}
        >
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

function sameNameClient({ clients, requestedName }: PublisherApproval) {
  return clients.find((client) => client.name === requestedName)
}

function initialPublisherChoice(approval: DeviceApproval): PublisherChoice {
  if (approval?.preset !== 'publisher') return { mode: 'unchosen' }
  const same = sameNameClient(approval)
  if (same) return { mode: 'continue-existing', clientId: same.id }
  return { mode: approval.clients.length === 0 ? 'create-new' : 'unchosen' }
}

function choiceAfterRefresh(
  choice: PublisherChoice,
  approval: DeviceApproval,
): PublisherChoice {
  const initial = initialPublisherChoice(approval)
  if (approval?.preset !== 'publisher') return initial
  if (choice.mode === 'create-new')
    return sameNameClient(approval) ? initial : choice
  if (choice.mode !== 'continue-existing') return initial
  if (approval.clients.some((client) => client.id === choice.clientId))
    return choice
  return approval.clients.length > 1
    ? { mode: 'continue-existing', clientId: '' }
    : initial
}

function continuesAs(
  choice: PublisherChoice,
  client: PublisherApproval['clients'][number] | undefined,
) {
  return choice.mode === 'continue-existing' && choice.clientId === client?.id
}

type RequestKind = 'cli' | 'agent' | 'app'

const REQUEST_COPY: Record<
  RequestKind,
  { compare: TKey; title: TKey; can: TKey[]; cannot?: TKey }
> = {
  cli: {
    compare: 'device.ask.cli',
    title: 'device.review.cli',
    can: [
      'device.can.cli.all',
      'device.can.cli.audience',
      'device.can.cli.delete',
    ],
  },
  agent: {
    compare: 'device.ask.cli',
    title: 'device.review.agent',
    can: ['device.can.agent.post', 'device.can.agent.read'],
    cannot: 'device.cannot.agent',
  },
  app: {
    compare: 'device.ask.app',
    title: 'device.review.app',
    can: [
      'device.can.app.create',
      'device.can.app.own',
      'device.can.app.delete',
      'device.can.app.share',
    ],
    cannot: 'device.cannot.app',
  },
}

const WIDEST_SCOPES: ReadonlySet<TKey> = new Set([
  'device.can.cli.all',
  'device.can.cli.delete',
  'device.can.app.delete',
])

type Stage = 'code' | 'ask' | 'review' | 'unusable' | 'result'

function stageOf(
  state: VerifyState,
  confirmed: boolean,
  agentApproval: AgentApproval | null,
): Stage {
  if (state.kind === 'done') return 'result'
  if (state.kind !== 'ready' && state.kind !== 'deciding') return 'code'
  if (agentApproval?.projectSelector && !agentApproval.fixedProject)
    return 'unusable'
  return confirmed ? 'review' : 'ask'
}

function stageTitle(stage: Stage, state: VerifyState, kind: RequestKind): TKey {
  switch (stage) {
    case 'code':
      return 'device.title'
    case 'ask':
      return 'device.ask.title'
    case 'review':
      return REQUEST_COPY[kind].title
    case 'unusable':
      return 'device.agent_project_unavailable.title'
    case 'result':
      return RESULT_COPY[state.kind === 'done' ? state.decision : 'denied']
        .title
  }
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

type BlockedField = 'publisher-choice' | 'publisher-client' | 'agent-project'

type Blocker = { field: BlockedField; focus: string; problem: TKey }

const BLOCKER_ERROR_ID: Record<BlockedField, string> = {
  'publisher-choice': 'publisher-choice-error',
  'publisher-client': 'publisher-client-error',
  'agent-project': 'agent-project-error',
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

function withResultFocus(state: VerifyState): VerifyState {
  return state.kind === 'done' ? withFocus(state) : state
}

function DeviceStatus({
  stage,
  state,
  codeProblem,
}: {
  stage: Stage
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
      {deviceAnnouncement(stage, state, codeProblem, t)}
    </ConsentStatusText>
  )
}

function readyAnnouncement(
  stage: Stage,
  notice: boolean,
  t: ReturnType<typeof useT>['t'],
): string | null {
  if (notice) return t('device.retry')
  if (stage === 'ask') return t('device.ready')
  if (stage === 'unusable')
    return `${t('device.agent_project_unavailable.title')} ${t('device.agent_project_unavailable')}`
  return null
}

function deviceAnnouncement(
  stage: Stage,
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
      return readyAnnouncement(stage, state.notice, t)
    case 'deciding':
      return t(
        state.decision === 'approved' ? 'device.approving' : 'device.denying',
      )
    case 'done':
      return state.focused ? null : resultText(state.decision, t)
    case 'already':
    case 'expired':
    case 'invalid':
    case 'not_found':
    case 'unavailable':
      return state.focused ? null : problemText(state.kind, t)
  }
}

const RESULT_COPY: Record<Decision, { title: TKey; body: TKey }> = {
  approved: {
    title: 'device.result.approved',
    body: 'device.result.approved.body',
  },
  denied: { title: 'device.result.denied', body: 'device.result.denied.body' },
}

function resultText(decision: Decision, t: ReturnType<typeof useT>['t']) {
  const { title, body } = RESULT_COPY[decision]
  return `${t(title)} ${t(body)}`
}

function problemText(kind: Problem, t: ReturnType<typeof useT>['t']) {
  const keys = deviceErrorMessageKeys(kind)
  return keys ? `${t(keys.title)} ${t(keys.body)}` : t('device.code.notFound')
}

function DeviceResult({
  decision,
  onStartOver,
}: {
  decision: Decision
  onStartOver: () => void
}) {
  const { t } = useT()
  const Icon = decision === 'approved' ? CheckCircleIcon : ProhibitIcon
  return (
    <div className="mt-4 flex flex-col items-center gap-4">
      <Icon
        aria-hidden
        className={cn(
          'size-8',
          decision === 'approved' ? 'text-success' : 'text-muted-foreground',
        )}
      />
      <p id={RESULT_BODY_ID} className="text-muted-foreground m-0 text-sm">
        {t(RESULT_COPY[decision].body)}
        {decision === 'approved' ? ` ${t('device.can.revoke')}` : null}
      </p>
      <Button
        type="button"
        variant="outline"
        className="max-sm:min-h-11"
        onClick={onStartOver}
      >
        {t('device.approveAnother')}
      </Button>
    </div>
  )
}

function DeviceQuestion({
  deciding,
  onConfirm,
  onDeny,
}: {
  deciding: boolean
  onConfirm: () => void
  onDeny: () => void
}) {
  const { t } = useT()
  return (
    <>
      <p
        id="device-approval-warning"
        role="note"
        className={cn(noteClassName, 'mt-4 mb-0 w-full max-w-80 text-left')}
      >
        {t('device.approval_warning')}
      </p>
      <ConsentActions className="w-full max-w-80 flex-col items-stretch">
        <Button
          type="button"
          aria-disabled={deciding || undefined}
          aria-describedby="device-approval-warning"
          className={heldButtonClassName}
          onClick={() => {
            if (!deciding) onConfirm()
          }}
        >
          {t('device.ask.yes')}
        </Button>
        <DenyButton
          label="device.ask.no"
          deciding={deciding}
          pending={deciding}
          onDeny={onDeny}
        />
      </ConsentActions>
    </>
  )
}

function DenyButton({
  label = 'device.deny',
  deciding,
  pending,
  onDeny,
}: {
  label?: TKey
  deciding: boolean
  pending: boolean
  onDeny: () => void
}) {
  const { t } = useT()
  return (
    <Button
      type="button"
      variant="outline"
      aria-disabled={deciding || undefined}
      className={heldButtonClassName}
      onClick={() => {
        if (!deciding) onDeny()
      }}
      pending={pending}
      pendingLabel={t('device.denying')}
    >
      {t(label)}
    </Button>
  )
}

const noteClassName =
  'border-border bg-muted/30 rounded-md border px-3 py-2 text-sm font-medium'

type StageProps = { stage: Stage; state: VerifyState; kind: RequestKind }

function DeviceTitle({
  ref,
  stage,
  state,
  kind,
}: StageProps & { ref: Ref<HTMLHeadingElement> }) {
  const { t } = useT()
  return (
    <h1
      ref={ref}
      tabIndex={-1}
      aria-describedby={stage === 'result' ? RESULT_BODY_ID : undefined}
      className={cn(
        landingTitleClassName,
        focusReturnTargetClassName,
        (stage === 'review' || isProblem(state)) && 'mb-3',
      )}
    >
      {t(stageTitle(stage, state, kind))}
    </h1>
  )
}

function DeviceIntro({ stage, state, kind }: StageProps) {
  const { t } = useT()
  if (isProblem(state)) return null
  return (
    <p className={cn(landingSubClassName, 'mb-4')}>
      {t(stage === 'ask' ? REQUEST_COPY[kind].compare : 'device.sub')}
    </p>
  )
}

function DeviceUnusable({
  notice,
  deciding,
  onStop,
}: {
  notice: ReactNode
  deciding: boolean
  onStop: () => void
}) {
  const { t } = useT()
  return (
    <>
      <p className={landingSubClassName}>
        {t('device.agent_project_unavailable')}
      </p>
      {notice}
      <DenyButton
        label="device.stop"
        deciding={deciding}
        pending={deciding}
        onDeny={onStop}
      />
    </>
  )
}

function DeviceCapability({ kind }: { kind: RequestKind }) {
  const { t } = useT()
  const { can, cannot } = REQUEST_COPY[kind]
  return (
    <div id="device-capability" className="mt-1 w-full max-w-80 text-left">
      <ConsentDetailList>
        <ConsentDetailTerm>{t('device.can.label')}</ConsentDetailTerm>
        <ConsentDetailValue>
          <ConsentScopeList>
            {can.map((key) => (
              <li
                key={key}
                className={cn(
                  'text-sm',
                  WIDEST_SCOPES.has(key) && 'font-medium',
                )}
              >
                {t(key)}
              </li>
            ))}
          </ConsentScopeList>
          {cannot ? <p className="mt-1.5 mb-0 text-sm">{t(cannot)}</p> : null}
          <p className="text-muted-foreground mt-1.5 mb-0 text-sm">
            {t('device.can.revoke')}
          </p>
        </ConsentDetailValue>
      </ConsentDetailList>
    </div>
  )
}

function RequestedName({ name }: { name: string }) {
  const { t } = useT()
  return (
    <div className="w-full max-w-80">
      <ConsentDetailList>
        <ConsentDetailTerm>
          {t('device.publisher.requestedName')}
        </ConsentDetailTerm>
        <ConsentDetailValue>
          <span className="text-sm font-medium wrap-anywhere">{name}</span>
          <span className="text-muted-foreground block text-sm">
            {t('device.publisher.nameSource')}
          </span>
        </ConsentDetailValue>
      </ConsentDetailList>
    </div>
  )
}

function PublisherIdentity({
  publisherApproval,
  choice,
  onChoiceChange,
  reason,
  disabled,
}: {
  publisherApproval: PublisherApproval
  choice: PublisherChoice
  onChoiceChange: (choice: PublisherChoice) => void
  reason: Blocker | null
  disabled: boolean
}) {
  const { t } = useT()
  const { clients } = publisherApproval
  if (clients.length === 0) return null
  const same = sameNameClient(publisherApproval)
  const clientField =
    choice.mode === 'continue-existing' && (!same || clients.length > 1) ? (
      <PublisherClientField
        clients={clients}
        clientId={choice.clientId}
        problem={problemFor(reason, 'publisher-client')}
        disabled={disabled}
        onChange={(clientId) =>
          onChoiceChange({ mode: 'continue-existing', clientId })
        }
      />
    ) : null
  return (
    <div className="mt-4 w-full max-w-80 text-left">
      <Stack gap="3">
        {same ? (
          <p id="publisher-same-name" className={cn(noteClassName, 'm-0')}>
            {t(
              continuesAs(choice, same)
                ? 'device.publisher.sameName'
                : 'device.publisher.continue.body',
            )}
          </p>
        ) : (
          <PublisherModeField
            choice={choice}
            onChoiceChange={onChoiceChange}
            problem={problemFor(reason, 'publisher-choice')}
            disabled={disabled}
          />
        )}
        {clientField}
      </Stack>
    </div>
  )
}

const PUBLISHER_MODES = [
  {
    mode: 'create-new',
    label: 'device.publisher.new',
    body: 'device.publisher.new.body',
  },
  {
    mode: 'continue-existing',
    label: 'device.publisher.continue',
    body: 'device.publisher.continue.body',
  },
] as const satisfies { mode: string; label: TKey; body: TKey }[]

function PublisherModeField({
  choice,
  onChoiceChange,
  problem,
  disabled,
}: {
  choice: PublisherChoice
  onChoiceChange: (choice: PublisherChoice) => void
  problem: TKey | null
  disabled: boolean
}) {
  const { t } = useT()
  const errorId = problem ? BLOCKER_ERROR_ID['publisher-choice'] : undefined
  return (
    <Field>
      <FieldLabel id="publisher-choice-label">
        {t('device.publisher.choice')}
      </FieldLabel>
      <RadioGroup
        aria-labelledby="publisher-choice-label"
        aria-describedby={errorId}
        aria-invalid={problem ? true : undefined}
        className="gap-3"
        disabled={disabled}
        value={choice.mode === 'unchosen' ? '' : choice.mode}
        onValueChange={(mode) =>
          onChoiceChange(
            mode === 'continue-existing'
              ? { mode, clientId: '' }
              : { mode: 'create-new' },
          )
        }
      >
        {PUBLISHER_MODES.map(({ mode, label, body }) => (
          <div key={mode} className="flex items-start gap-2">
            <RadioGroupItem
              id={`publisher-${mode}`}
              value={mode}
              aria-describedby={describedBy(`publisher-${mode}-body`, errorId)}
              className="mt-0.5"
            />
            <div className="grid gap-0.5">
              <FieldLabel htmlFor={`publisher-${mode}`}>{t(label)}</FieldLabel>
              <p
                id={`publisher-${mode}-body`}
                className="text-muted-foreground m-0 text-sm"
              >
                {t(body)}
              </p>
            </div>
          </div>
        ))}
      </RadioGroup>
      {problem ? (
        <FieldError id={errorId} announce={false}>
          {t(problem)}
        </FieldError>
      ) : null}
    </Field>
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
  'max-sm:min-h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-50'

function RetryNotice() {
  const { t } = useT()
  return (
    <Alert
      variant="destructive"
      role={undefined}
      className="mt-4 w-full max-w-80 text-left"
    >
      <AlertDescription>{t('device.retry')}</AlertDescription>
    </Alert>
  )
}

function DeviceDecisionActions({
  approveLabel,
  describedById,
  reason,
  blocker,
  deciding,
  onHold,
  onDecision,
}: {
  approveLabel: TKey
  describedById: string | undefined
  reason: Blocker | null
  blocker: Blocker | null
  deciding: Decision | null
  onHold: () => void
  onDecision: (decision: Decision) => void
}) {
  const { t } = useT()
  const hint = reason ? null : blocker
  return (
    <>
      {hint ? (
        <p
          id="device-approve-hint"
          className="text-muted-foreground mt-4 mb-0 w-full max-w-80 text-left text-sm"
        >
          {t(hint.problem)}
        </p>
      ) : null}
      <ConsentActions className="w-full max-w-80 *:min-w-0 *:flex-1">
        <Button
          type="button"
          aria-disabled={blocker !== null || deciding !== null || undefined}
          className={heldButtonClassName}
          aria-describedby={describedBy(
            'device-capability',
            describedById,
            reason
              ? BLOCKER_ERROR_ID[reason.field]
              : hint && 'device-approve-hint',
          )}
          onClick={() => {
            if (deciding) return
            if (blocker) return onHold()
            onDecision('approved')
          }}
          pending={deciding === 'approved'}
          pendingLabel={t('device.approving')}
        >
          {t(approveLabel)}
        </Button>
        <DenyButton
          deciding={deciding !== null}
          pending={deciding === 'denied'}
          onDeny={() => onDecision('denied')}
        />
      </ConsentActions>
    </>
  )
}

function entryFromQuery(query: string) {
  return { value: formatDeviceUserCode(query), confirmed: false }
}

function useDeviceCodeInput(initialCode: string) {
  const [stored, setStored] = useState(() => ({
    sourceQuery: initialCode,
    ...entryFromQuery(initialCode),
  }))
  const fresh = { sourceQuery: initialCode, ...entryFromQuery(initialCode) }
  if (stored.sourceQuery !== initialCode) setStored(fresh)
  const entry = stored.sourceQuery === initialCode ? stored : fresh
  return {
    userCode: entry.value,
    confirmed: entry.confirmed,
    confirmCode: () => setStored({ ...entry, confirmed: true }),
    editCode: (value: string) =>
      setStored({
        ...entry,
        value: formatDeviceUserCode(value),
        confirmed: false,
      }),
    clearCode: () => setStored({ ...entry, value: '', confirmed: false }),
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

function useCodeVerification({
  cleanCode,
  complete,
  codeInputRef,
  titleRef,
  onVerified,
}: {
  cleanCode: string
  complete: boolean
  codeInputRef: RefObject<HTMLInputElement | null>
  titleRef: RefObject<HTMLHeadingElement | null>
  onVerified: (code: string, approval: DeviceApproval) => void
}) {
  const [state, dispatch] = useState<VerifyState>({ kind: 'idle' })
  const [verifyRequest, setVerifyRequest] = useState(0)
  const currentCleanCode = useRef(cleanCode)
  const onVerifiedRef = useRef(onVerified)
  useLayoutEffect(() => {
    currentCleanCode.current = cleanCode
    onVerifiedRef.current = onVerified
  })

  useEffect(() => {
    if (!complete) {
      dispatch({ kind: 'idle' })
      return
    }
    const verificationCode = cleanCode
    let cancelled = false
    const dispatchIfCurrent = (next: VerifyState) => {
      if (cancelled || currentCleanCode.current !== verificationCode) return
      const leavesInput = document.activeElement === codeInputRef.current
      flushSync(() => dispatch(leavesInput ? withResultFocus(next) : next))
      if (leavesInput && !codeInputRef.current) titleRef.current?.focus()
    }
    dispatch({ kind: 'checking', code: verificationCode })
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
            onVerifiedRef.current(verificationCode, verifiedApproval)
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
  }, [cleanCode, complete, verifyRequest, codeInputRef, titleRef])

  return {
    state,
    dispatch,
    recheck: () => setVerifyRequest((request) => request + 1),
    isCurrentCode: (code: string) => currentCleanCode.current === code,
  }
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
  const { userCode, confirmed } = codeEntry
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
  const [selectedProject, setSelectedProject] =
    useState<ProjectCandidateOption | null>(null)
  const { fixedProject, effectiveProjectId } = deviceProjectSelection(
    agentApproval,
    selectedProject,
  )
  const cleanCode = useMemo(() => cleanDeviceUserCode(userCode), [userCode])
  const complete = cleanCode.length === DEVICE_USER_CODE_LENGTH
  const codeInputRef = useRef<HTMLInputElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const { state, dispatch, recheck, isCurrentCode } = useCodeVerification({
    cleanCode,
    complete,
    codeInputRef,
    titleRef,
    onVerified: (code, approval) => {
      setVerifiedAgentApproval({ code, approval })
      setSelectedProject(null)
      setPublisherChoice(initialPublisherChoice(approval))
    },
  })

  const blocker = approvalBlocker({
    publisherApproval,
    publisherChoice,
    agentApproval,
    effectiveProjectId,
  })
  const reason = heldCode === cleanCode ? blocker : null

  const settle = (next: VerifyState) => {
    const focusMoves = next.kind !== 'ready'
    flushSync(() => dispatch(focusMoves ? withFocus(next) : next))
    if (next.kind === 'done') titleRef.current?.focus()
    else if (focusMoves) codeInputRef.current?.focus()
  }

  const decide = async (decision: Decision) => {
    if (!complete || state.kind !== 'ready' || state.code !== cleanCode) return
    if (decision === 'approved' && (!confirmed || blocker)) return
    const code = cleanCode
    const isCurrent = () => isCurrentCode(code)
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
      setPublisherChoice(choiceAfterRefresh(publisherChoice, outcome.refreshed))
    }
    settle(outcome.next)
  }

  const confirmCode = () => {
    flushSync(codeEntry.confirmCode)
    titleRef.current?.focus()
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
  const kind = requestKind(publisherApproval, agentApproval)
  const stage = stageOf(shownState, confirmed, agentApproval)
  const notice =
    shownState.kind === 'ready' && shownState.notice ? <RetryNotice /> : null
  return (
    <LandingShell>
      <LandingHero className="pb-6">
        <FocusedFlowBrand />
        <DeviceTitle
          ref={titleRef}
          stage={stage}
          state={shownState}
          kind={kind}
        />
        {stage === 'code' || stage === 'ask' ? (
          <>
            <DeviceIntro stage={stage} state={shownState} kind={kind} />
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
              onPaste={(code) => {
                setCodeProblem((count) => (code ? 0 : count + 1))
                codeEntry.editCode(code)
              }}
              onIncomplete={() => setCodeProblem((count) => count + 1)}
              onRecheck={recheck}
              onRetry={() => {
                codeInputRef.current?.focus()
                recheck()
              }}
            />
          </>
        ) : null}

        <DeviceStatus
          stage={stage}
          state={shownState}
          codeProblem={codeProblem}
        />

        {stage === 'ask' ? (
          <>
            {notice}
            <DeviceQuestion
              deciding={deciding !== null}
              onConfirm={confirmCode}
              onDeny={() => void decide('denied')}
            />
          </>
        ) : null}

        {stage === 'review' ? (
          <DeviceReview
            kind={kind}
            account={account}
            code={cleanCode}
            agentApproval={agentApproval}
            fixedProject={fixedProject}
            selectedProject={selectedProject}
            onProjectChange={setSelectedProject}
            publisherApproval={publisherApproval}
            publisherChoice={publisherChoice}
            onPublisherChoiceChange={setPublisherChoice}
            notice={notice}
            blocker={blocker}
            reason={reason}
            deciding={deciding}
            onHold={holdApproval}
            onDecision={(decision) => void decide(decision)}
          />
        ) : null}

        {stage === 'unusable' ? (
          <DeviceUnusable
            notice={notice}
            deciding={deciding !== null}
            onStop={() => void decide('denied')}
          />
        ) : null}

        {shownState.kind === 'done' ? (
          <DeviceResult
            decision={shownState.decision}
            onStartOver={startOver}
          />
        ) : null}
      </LandingHero>
      <PublicFooter variant="minimal" />
    </LandingShell>
  )
}

function requestKind(
  publisherApproval: PublisherApproval | null,
  agentApproval: AgentApproval | null,
): RequestKind {
  if (publisherApproval) return 'app'
  return agentApproval ? 'agent' : 'cli'
}

function DeviceReview({
  kind,
  account,
  code,
  agentApproval,
  fixedProject,
  selectedProject,
  onProjectChange,
  publisherApproval,
  publisherChoice,
  onPublisherChoiceChange,
  notice,
  blocker,
  reason,
  deciding,
  onHold,
  onDecision,
}: {
  kind: RequestKind
  account: Route.ComponentProps['loaderData']['account']
  code: string
  agentApproval: AgentApproval | null
  fixedProject: ProjectCandidateOption | null
  selectedProject: ProjectCandidateOption | null
  onProjectChange: (project: ProjectCandidateOption | null) => void
  publisherApproval: PublisherApproval | null
  publisherChoice: PublisherChoice
  onPublisherChoiceChange: (choice: PublisherChoice) => void
  notice: ReactNode
  blocker: Blocker | null
  reason: Blocker | null
  deciding: Decision | null
  onHold: () => void
  onDecision: (decision: Decision) => void
}) {
  const disabled = deciding !== null
  const same = publisherApproval ? sameNameClient(publisherApproval) : undefined
  return (
    <>
      {publisherApproval ? (
        <RequestedName name={publisherApproval.requestedName} />
      ) : null}
      {account ? <DeviceAccount account={account} disabled={disabled} /> : null}
      {publisherApproval ? (
        <PublisherIdentity
          publisherApproval={publisherApproval}
          choice={publisherChoice}
          onChoiceChange={onPublisherChoiceChange}
          reason={reason}
          disabled={disabled}
        />
      ) : null}
      {agentApproval ? (
        <AgentProjectField
          agentApproval={agentApproval}
          fixedProject={fixedProject}
          selectedProject={selectedProject}
          cleanCode={code}
          problem={problemFor(reason, 'agent-project')}
          disabled={disabled}
          onSelect={onProjectChange}
        />
      ) : null}
      <DeviceCapability kind={kind} />
      {notice}
      <DeviceDecisionActions
        approveLabel={
          continuesAs(publisherChoice, same)
            ? 'device.approve.continue'
            : 'device.approve'
        }
        describedById={same ? 'publisher-same-name' : undefined}
        reason={reason}
        blocker={blocker}
        deciding={deciding}
        onHold={onHold}
        onDecision={onDecision}
      />
    </>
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
  onPaste: (code: string) => void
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
  const readOnly = state.kind === 'deciding'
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
            if (pasted === null) onEdit(value)
            else onPaste(pasted)
          }}
          onPaste={(event) => {
            if (readOnly) return
            const pasted = readPastedDeviceCode(
              event.clipboardData.getData('text'),
            )
            if (pasted === null) return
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
  agentApproval,
  effectiveProjectId,
}: {
  publisherApproval: PublisherApproval | null
  publisherChoice: PublisherChoice
  agentApproval: AgentApproval | null
  effectiveProjectId: string
}): Blocker | null {
  if (publisherApproval && publisherChoice.mode === 'unchosen')
    return {
      field: 'publisher-choice',
      focus: 'publisher-create-new',
      problem: 'device.publisher.choiceRequired',
    }
  if (
    publisherApproval &&
    publisherChoice.mode === 'continue-existing' &&
    !publisherChoice.clientId
  )
    return {
      field: 'publisher-client',
      focus: 'publisher-client',
      problem: 'device.publisher.clientRequired',
    }
  if (agentApproval && !effectiveProjectId)
    return {
      field: 'agent-project',
      focus: 'agent-project',
      problem: 'device.agent_project_required',
    }
  return null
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

function AgentProjectField({
  agentApproval,
  fixedProject,
  selectedProject,
  cleanCode,
  problem,
  disabled,
  onSelect,
}: {
  agentApproval: AgentApproval
  fixedProject: ProjectCandidateOption | null
  selectedProject: ProjectCandidateOption | null
  cleanCode: string
  problem: TKey | null
  disabled: boolean
  onSelect: (project: ProjectCandidateOption | null) => void
}) {
  const { t } = useT()
  const errorId = BLOCKER_ERROR_ID['agent-project']
  if (agentApproval.projectSelector)
    return (
      <div className="w-full max-w-80">
        <ConsentDetailList>
          <ConsentDetailTerm>{t('device.agent_project')}</ConsentDetailTerm>
          <ConsentDetailValue>
            <span className="text-sm font-medium wrap-anywhere">
              {fixedProject?.name}
            </span>
          </ConsentDetailValue>
        </ConsentDetailList>
      </div>
    )
  return (
    <Field className="mt-2 max-w-80 text-left">
      <FieldLabel id="agent-project-label" htmlFor="agent-project">
        {t('device.agent_project.choose')}
      </FieldLabel>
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
      {problem ? (
        <FieldError id={errorId} announce={false}>
          {t(problem)}
        </FieldError>
      ) : null}
    </Field>
  )
}

function deviceProjectSelection(
  agentApproval: AgentApproval | null,
  selectedProject: ProjectCandidateOption | null,
) {
  const fixedProject = agentApproval?.fixedProject ?? null
  const effectiveProject = agentApproval?.projectSelector
    ? fixedProject
    : selectedProject
  return { fixedProject, effectiveProjectId: effectiveProject?.id ?? '' }
}

export const meta = pageTitleMeta('device.title')
