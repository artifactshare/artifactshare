import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import { useSearchParams } from 'react-router'
import {
  ConsentActions,
  ConsentDetailList,
  ConsentDetailTerm,
  ConsentDetailValue,
  ConsentErrorAlert,
  ConsentScopeList,
} from '~/components/app/consent-panel'
import { DeviceAccount } from '~/components/app/device-account'
import { LandingHero, LandingShell } from '~/components/app/landing-shell'
import {
  landingSubClassName,
  landingTitleClassName,
} from '~/components/app/landing-styles'
import { Button } from '@artifactshare/ui/button'
import { FieldLabel } from '@artifactshare/ui/field'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { useT } from '~/hooks/use-t'
import { FocusedFlowBrand } from '~/components/app/focused-flow-brand'
import type { TKey } from '~/i18n/messages'
import {
  chooseMcpAccess,
  loadMcpAccess,
  oauthClientInfo,
  oauthConsent,
} from '~/lib/auth-client'
import { installedApp } from '~/lib/installed-apps'
import { mcpAccessSchema, type McpAccess } from '~/lib/mcp-connection'
import { catalogPageTitle } from '~/lib/page-title'
import { userContext } from '~/middleware/context'
import type { Route } from './+types/consent'

const SCOPE_LABEL: Record<string, TKey> = {
  openid: 'oa.scope.openid',
  profile: 'oa.scope.profile',
  email: 'oa.scope.email',
  offline_access: 'oa.scope.offline_access',
}

const APP_SCOPES = [
  ['files:app', 'oa.app.scope.files'],
  ['meetings:write', 'oa.app.scope.meetings'],
] as const satisfies readonly (readonly [string, TKey])[]

const OWN_APP_LABELS = { allow: 'oa.app.allow', deny: 'oa.app.deny' } as const
const OTHER_APP_LABELS = {
  allow: 'oa.consent.allow',
  deny: 'oa.consent.deny',
} as const

const FILES_SCOPE = 'artifactshare:access'

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect

function useConsentRequest(params: URLSearchParams) {
  const clientId = params.get('client_id') ?? ''
  const requestedScopesParam = params.get('scope') ?? ''
  const requestedScopes = useMemo(
    () => requestedScopesParam.split(' ').filter(Boolean),
    [requestedScopesParam],
  )
  const requestKey = canonicalQueryIdentity(params)
  const expiresAtMs = expiresAtMsOf(params)
  const activeRequestKey = useRef(requestKey)
  const [state, dispatch] = useReducer(consentReducer, {
    key: requestKey,
    info: clientId ? { kind: 'loading' } : { kind: 'unavailable' },
    busy: false,
    failure: null,
  })
  const clientInfo =
    state.key === requestKey
      ? state.info
      : ({ kind: 'loading' } satisfies ConsentInfoState)

  useIsomorphicLayoutEffect(() => {
    activeRequestKey.current = requestKey
  }, [requestKey])

  useEffect(() => {
    dispatch({
      type: 'request-changed',
      key: requestKey,
      info: clientId ? { kind: 'loading' } : { kind: 'unavailable' },
    })
    if (!clientId) {
      return
    }
    let cancelled = false
    const access = requestedScopes.includes(FILES_SCOPE)
      ? loadMcpAccess(clientId)
      : Promise.resolve(null)
    Promise.all([oauthClientInfo(clientId), access])
      .then(([res, earlier]) => {
        if (!cancelled) {
          const info = consentInfoFrom(res, requestedScopes, earlier)
          dispatch({ type: 'client-info', key: requestKey, info })
        }
      })
      .catch(() => {
        if (!cancelled) {
          dispatch({
            type: 'client-info',
            key: requestKey,
            info: { kind: 'unavailable' },
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [clientId, requestKey, requestedScopes])

  const expired = state.key === requestKey && state.failure === 'expired'
  const available = clientInfo.kind === 'ready'

  const decide = async (accept: boolean, access: McpAccess | null = null) => {
    if (state.busy || expired || (accept && !available)) return
    const decisionRequestKey = requestKey
    dispatch({ type: 'busy-changed', key: decisionRequestKey, busy: true })
    try {
      if (access) await chooseMcpAccess(clientId, access)
      const res = await oauthConsent(accept)
      const url = redirectUrlOf(res)
      if (url && activeRequestKey.current === decisionRequestKey) {
        if (!isRedirecting(res)) window.location.href = url
        return
      }
    } catch {
      // fall through to the error state below
    }
    dispatch({
      type: 'failed',
      key: decisionRequestKey,
      failure: hasExpired(expiresAtMs) ? 'expired' : 'retryable',
    })
  }

  return {
    clientInfo,
    state,
    expired,
    available,
    retryableFailure: state.failure === 'retryable' && state.key === requestKey,
    decide,
  }
}

export function loader({ context }: Route.LoaderArgs) {
  const user = context.get(userContext)
  return { account: user && { email: user.email, workspace: user.hd } }
}

type Account = Awaited<ReturnType<typeof loader>>['account']

export default function Consent({
  loaderData,
}: Pick<Route.ComponentProps, 'loaderData'>) {
  const { t } = useT()
  const [params] = useSearchParams()
  const [choice, setChoice] = useState<{ app: string; access: McpAccess }>()
  const { clientInfo, state, expired, available, retryableFailure, decide } =
    useConsentRequest(params)
  const app = params.get('client_id') ?? ''
  const ownApp = installedApp(app)
  const earlier = clientInfo.kind === 'ready' ? clientInfo.access : null
  const access = earlier && choice?.app === app ? choice.access : earlier

  if (expired)
    return (
      <ExpiredConsent
        app={clientInfo.kind === 'ready' ? clientInfo.name : null}
      />
    )

  return (
    <LandingShell>
      <LandingHero>
        <FocusedFlowBrand />
        <ConsentHeading
          appName={ownApp?.name}
          unavailable={clientInfo.kind === 'unavailable'}
        />

        {clientInfo.kind === 'ready' ? (
          ownApp ? (
            <OwnAppRequest
              account={loaderData.account}
              scopes={clientInfo.scopes}
              busy={state.busy}
            />
          ) : (
            <OtherAppRequest
              name={clientInfo.name}
              scopes={clientInfo.scopes}
              access={access}
              busy={state.busy}
              onAccessChange={(next) => setChoice({ app, access: next })}
            />
          )
        ) : null}

        {clientInfo.kind === 'loading' ? (
          <p role="status">{t('oa.consent.loading')}</p>
        ) : null}

        {clientInfo.kind === 'unavailable' ? (
          <UnavailableConsent busy={state.busy} onClose={() => decide(false)} />
        ) : null}

        <ConsentDecision
          available={available}
          busy={state.busy}
          failed={retryableFailure}
          isOwnApp={Boolean(ownApp)}
          onAllow={() => decide(true, access)}
          onDeny={() => decide(false)}
        />
      </LandingHero>
    </LandingShell>
  )
}

function ConsentHeading({
  appName,
  unavailable,
}: {
  appName: string | undefined
  unavailable: boolean
}) {
  const { t } = useT()
  if (unavailable)
    return (
      <h1 className={landingTitleClassName}>
        {t('oa.consent.unavailable.title')}
      </h1>
    )
  return (
    <>
      <h1 className={landingTitleClassName}>
        {appName ? t('oa.app.title', { app: appName }) : t('oa.consent.title')}
      </h1>
      <p className={landingSubClassName}>
        {t(appName ? 'oa.app.sub' : 'oa.consent.sub')}
      </p>
    </>
  )
}

function UnavailableConsent({
  busy,
  onClose,
}: {
  busy: boolean
  onClose: () => void
}) {
  const { t } = useT()
  return (
    <>
      <ConsentErrorAlert>{t('oa.consent.unavailable.body')}</ConsentErrorAlert>
      <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
        {t('oa.consent.close')}
      </Button>
    </>
  )
}

function OwnAppRequest({
  account,
  scopes,
  busy,
}: {
  account: Account
  scopes: string[]
  busy: boolean
}) {
  const { t } = useT()
  const requested = new Set(scopes)
  return (
    <>
      {account ? <DeviceAccount account={account} disabled={busy} /> : null}
      <div className="grid w-full max-w-80 gap-4 text-left text-sm">
        <section aria-labelledby="own-app-can" className="grid gap-1.5">
          <h2 id="own-app-can" className="m-0 text-sm font-semibold">
            {t('oa.app.can')}
          </h2>
          <ConsentScopeList>
            {APP_SCOPES.filter(([scope]) => requested.has(scope)).map(
              ([scope, label]) => (
                <li key={scope}>{t(label)}</li>
              ),
            )}
          </ConsentScopeList>
          <p className="m-0">{t('oa.app.limit')}</p>
        </section>
        <p className="text-muted-foreground m-0">{t('oa.app.later')}</p>
        <p className="m-0 font-medium">{t('oa.app.caution')}</p>
      </div>
    </>
  )
}

function OtherAppRequest({
  name,
  scopes,
  access,
  busy,
  onAccessChange,
}: {
  name: string
  scopes: string[]
  access: McpAccess | null
  busy: boolean
  onAccessChange: (access: McpAccess) => void
}) {
  const { t } = useT()
  return (
    <>
      <ConsentDetailList>
        <ConsentDetailTerm>{t('oa.consent.app')}</ConsentDetailTerm>
        <ConsentDetailValue>
          <span className="font-medium">{name}</span>
          <span className="text-muted-foreground block text-sm">
            {t('oa.consent.appNote')}
          </span>
        </ConsentDetailValue>
      </ConsentDetailList>
      {access ? (
        <AccessChoice
          access={access}
          disabled={busy}
          onChange={onAccessChange}
        />
      ) : null}
      <AccountScopes scopes={scopes} />
    </>
  )
}

function ConsentDecision({
  available,
  busy,
  failed,
  isOwnApp,
  onAllow,
  onDeny,
}: {
  available: boolean
  busy: boolean
  failed: boolean
  isOwnApp: boolean
  onAllow: () => void
  onDeny: () => void
}) {
  const { t } = useT()
  const labels = isOwnApp ? OWN_APP_LABELS : OTHER_APP_LABELS
  return (
    <>
      {failed ? (
        <ConsentErrorAlert className={isOwnApp ? 'mt-4 max-w-80' : undefined}>
          {t('oa.consent.error')}
        </ConsentErrorAlert>
      ) : null}
      {available ? (
        <ConsentActions
          className={isOwnApp ? 'w-full max-w-80 *:flex-1' : undefined}
        >
          <Button type="button" disabled={busy} onClick={onAllow}>
            {busy ? t('oa.consent.working') : t(labels.allow)}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onDeny}
          >
            {t(labels.deny)}
          </Button>
        </ConsentActions>
      ) : null}
    </>
  )
}

function AccountScopes({ scopes }: { scopes: string[] }) {
  const { t } = useT()
  const account = scopes.filter((scope) => scope !== FILES_SCOPE)
  if (account.length === 0) return null
  return (
    <ConsentDetailList>
      <ConsentDetailTerm>{t('oa.consent.scopes')}</ConsentDetailTerm>
      <ConsentDetailValue>
        <ConsentScopeList>
          {account.map((scope) => {
            const label = SCOPE_LABEL[scope]
            return (
              <li key={scope} className="text-sm">
                {label ? t(label) : scope}
              </li>
            )
          })}
        </ConsentScopeList>
      </ConsentDetailValue>
    </ConsentDetailList>
  )
}

function AccessChoice({
  access,
  disabled,
  onChange,
}: {
  access: McpAccess
  disabled: boolean
  onChange: (access: McpAccess) => void
}) {
  const { t } = useT()
  return (
    <div className="my-4 grid w-full max-w-90 gap-2 text-left">
      <p id="consent-access" className="text-muted-foreground text-xs">
        {t('oa.consent.access')}
      </p>
      <RadioGroup
        aria-labelledby="consent-access"
        aria-describedby="consent-access-later"
        className="gap-3"
        disabled={disabled}
        value={access}
        onValueChange={(value) => onChange(mcpAccessSchema.parse(value))}
      >
        {mcpAccessSchema.options.map((option) => (
          <div key={option} className="flex items-start gap-2">
            <RadioGroupItem
              id={`consent-access-${option}`}
              value={option}
              aria-describedby={`consent-access-${option}-body`}
              className="mt-0.5"
            />
            <div className="grid gap-0.5">
              <FieldLabel htmlFor={`consent-access-${option}`}>
                {t(`oa.consent.access.${option}`)}
              </FieldLabel>
              <p
                id={`consent-access-${option}-body`}
                className="text-muted-foreground text-sm"
              >
                {t(`oa.consent.access.${option}.body`)}
              </p>
            </div>
          </div>
        ))}
      </RadioGroup>
      <p id="consent-access-later" className="text-muted-foreground text-sm">
        {t('oa.consent.later')}
      </p>
    </div>
  )
}

function ExpiredConsent({ app }: { app: string | null }) {
  const { t } = useT()
  return (
    <LandingShell>
      <LandingHero>
        <FocusedFlowBrand />
        <h1 className={landingTitleClassName}>
          {t('oa.consent.expired.title')}
        </h1>
        <p role="alert" className={landingSubClassName}>
          {t('oa.consent.expired.body', {
            app: app ?? t('oa.consent.expired.thisApp'),
          })}
        </p>
      </LandingHero>
    </LandingShell>
  )
}

type ConsentState = {
  key: string
  info: ConsentInfoState
  busy: boolean
  failure: ConsentFailure | null
}

type ConsentFailure = 'retryable' | 'expired'

type ConsentAction =
  | { type: 'request-changed'; key: string; info: ConsentInfoState }
  | { type: 'client-info'; key: string; info: ConsentInfoState }
  | { type: 'busy-changed'; key: string; busy: boolean }
  | { type: 'failed'; key: string; failure: ConsentFailure }

function consentReducer(
  state: ConsentState,
  action: ConsentAction,
): ConsentState {
  switch (action.type) {
    case 'request-changed':
      return { key: action.key, info: action.info, busy: false, failure: null }
    case 'client-info':
      return state.key === action.key ? { ...state, info: action.info } : state
    case 'busy-changed':
      return state.key === action.key
        ? { ...state, busy: action.busy, failure: null }
        : state
    case 'failed':
      return state.key === action.key && state.failure !== 'expired'
        ? { ...state, busy: false, failure: action.failure }
        : state
  }
}

type ConsentInfoState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; name: string; scopes: string[]; access: McpAccess | null }

export function consentInfoFrom(
  res: unknown,
  requestedScopes: string[],
  access: McpAccess | null = null,
): ConsentInfoState {
  const data = (res as { data?: unknown } | null)?.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { kind: 'unavailable' }
  }
  const record = data as Record<string, unknown>
  const name = record.client_name
  if (name !== undefined && typeof name !== 'string') {
    return { kind: 'unavailable' }
  }
  const clientId = record.client_id
  if (clientId !== undefined && typeof clientId !== 'string') {
    return { kind: 'unavailable' }
  }
  const clientUri = record.client_uri
  const scopes = requestedScopes.filter(Boolean)
  const displayName =
    typeof name === 'string' && name.trim().length > 0
      ? name.trim()
      : typeof clientUri === 'string'
        ? (hostOf(clientUri) ?? clientId?.trim() ?? '')
        : (clientId?.trim() ?? '')
  return displayName.length > 0 && scopes.length > 0
    ? { kind: 'ready', name: displayName, scopes, access }
    : { kind: 'unavailable' }
}

function hostOf(uri: string | null): string | null {
  if (!uri) return null
  try {
    const host = new URL(uri).host
    return host || null
  } catch {
    return null
  }
}

// agent-allow(comment): the Better Auth client goes there by itself then, and a second visit finds the one-time address of a desktop app closed
function isRedirecting(res: unknown): boolean {
  const data = (res as { data?: { redirect?: unknown } | null } | null)?.data
  return data?.redirect === true
}

function redirectUrlOf(res: unknown): string | null {
  const data = (res as { data?: unknown } | null)?.data
  if (!data || typeof data !== 'object') return null
  for (const key of ['url', 'redirectURI', 'redirectUri', 'redirect_uri']) {
    const value = (data as Record<string, unknown>)[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return null
}

function expiresAtMsOf(params: URLSearchParams): number | null {
  const exp = Number(params.get('exp'))
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null
}

function hasExpired(expiresAtMs: number | null): boolean {
  return expiresAtMs !== null && Date.now() >= expiresAtMs
}

function canonicalQueryIdentity(params: URLSearchParams): string {
  const canonical = new URLSearchParams(params)
  canonical.sort()
  return canonical.toString()
}

export function meta({ matches, location }: Route.MetaArgs) {
  const app = installedApp(
    new URLSearchParams(location.search).get('client_id'),
  )
  return app
    ? catalogPageTitle(matches, 'oa.app.title', { app: app.name })
    : catalogPageTitle(matches, 'oa.consent.title')
}
