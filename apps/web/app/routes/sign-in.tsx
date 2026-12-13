import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useRouteLoaderData, useSearchParams } from 'react-router'
import {
  AuthAlert,
  AuthCard,
  AuthDivider,
  AuthFootnote,
  AuthFormStack,
  AuthHint,
  AuthLinksRow,
  AuthMaintenanceNotice,
  AuthProviders,
} from '~/components/app/auth-card'
import { LastUsedBadge } from '~/components/app/last-used-badge'
import { SignInOptions } from '~/components/app/sign-in-options'
import { SubmitButton } from '~/components/form/submit-button'
import { Button } from '~/components/ui/button'
import { Field, FieldError, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import {
  sendSignInOtp,
  signInWithOtp,
  type AuthFetchResult,
} from '~/lib/auth-client'
import { useForm } from '~/lib/forms'
import {
  sendCodeError,
  signInCodeDigits,
  signInCodeFormSchema,
  signInEmailFormSchema,
  verifyCodeError,
} from '~/lib/sign-in-form'
import { cn } from '~/lib/utils'
import { oauthAuthorizePath } from '~/lib/mcp-metadata'
import { safeInternalNext } from '~/lib/safe-next'
import {
  buildSignInErrorCallback,
  signInIntent,
  signInMethod,
} from '~/lib/sign-in-context'
import { PublicFooter } from '~/components/app/public-footer'
import { ANALYTICS_EVENTS, ANALYTICS_PARAMS } from '~/lib/analytics/events'
import { trackEvent } from '~/lib/analytics/track.client'
import { captureAuthAttempt } from '~/lib/analytics/auth-attempt.client'
import { captureFirstTouch } from '~/lib/analytics/first-touch.client'
import { artifactIdFromReturnPath } from '~/lib/analytics/first-touch'
import { pageTitleMeta } from '~/lib/page-title'
type Step =
  | { kind: 'email'; email: string }
  | { kind: 'code'; email: string; resent: number }

type PendingAction = 'send' | 'verify' | 'resend'
type Submission = ReturnType<typeof useClientSubmitLock<PendingAction>>

const busyLinkClassName =
  'aria-disabled:pointer-events-none aria-disabled:opacity-50'

async function authFailure(request: () => Promise<AuthFetchResult>) {
  try {
    return (await request()).error ?? null
  } catch {
    return 'offline' as const
  }
}

function useProblemFocus() {
  const [said, setSaid] = useState<{ text: string; count: number } | null>(null)
  const say = (text: string) =>
    setSaid((current) => ({ text, count: (current?.count ?? 0) + 1 }))
  return {
    announcement: said
      ? `${said.text}${said.count % 2 === 0 ? ' ' : ''}`
      : null,
    clear: () => setSaid(null),
    say,
    show(
      target: HTMLInputElement | HTMLButtonElement | null,
      text: string,
      { select = false } = {},
    ) {
      if (!target) return
      if (document.activeElement === target) say(text)
      else target.focus()
      if (select && target instanceof HTMLInputElement) target.select()
    },
  }
}

function submitFailed(intent: { type: string } | undefined) {
  return intent?.type === 'submit'
}

const MAINTENANCE_NOTICE_ID = 'signin-maintenance'
const LOCKED_OUT = 'signin.otp.tooManyAttempts' satisfies TKey

export default function SignIn() {
  const { t } = useT()
  const [params] = useSearchParams()
  const rootData = useRouteLoaderData('root') as
    | {
        maintenance?: boolean
        analyticsConsent?: { shouldLoadAnalytics: boolean }
      }
    | undefined
  const maintenance = rootData?.maintenance === true

  const isOAuth = params.has('client_id') && params.has('sig')

  const [step, setStep] = useState<Step>({ kind: 'email', email: '' })
  const submission = useClientSubmitLock<PendingAction>()
  const emailInputRef = useRef<HTMLInputElement>(null)
  const codeInputRef = useRef<HTMLInputElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)

  const callbackURL = isOAuth
    ? `${oauthAuthorizePath}?${params.toString()}`
    : safeInternalNext(params.get('next'))

  const shouldLoadAnalytics =
    rootData?.analyticsConsent?.shouldLoadAnalytics ?? false
  useEffect(() => {
    if (isOAuth) return
    captureFirstTouch({
      shouldLoadAnalytics,
      artifactId: artifactIdFromReturnPath(callbackURL),
    })
  }, [isOAuth, shouldLoadAnalytics, callbackURL])

  const providerError = params.get('error')
  const intent = signInIntent(params)
  const method = signInMethod(params, providerError)
  const [emailOpen, setEmailOpen] = useState(method === 'email')
  const sending = submission.pending === 'send'

  const showCodeStep = (email: string) => {
    captureAuthAttempt({ method: 'email', callbackURL, shouldLoadAnalytics })
    flushSync(() => setStep({ kind: 'code', email, resent: 0 }))
    codeInputRef.current?.focus()
  }
  const showEmailStep = (email: string) => {
    flushSync(() => setStep({ kind: 'email', email }))
    emailInputRef.current?.focus()
  }
  const toggleEmail = () => {
    if (sending) return
    if (!emailOpen)
      trackEvent(ANALYTICS_EVENTS.signUpStart, {
        [ANALYTICS_PARAMS.method]: 'email',
      })
    flushSync(() => setEmailOpen(!emailOpen))
    if (emailOpen) toggleRef.current?.focus()
    else emailInputRef.current?.focus()
  }

  const { title, sub, providerErrorMessage } = signInCopy(
    isOAuth,
    intent,
    providerError,
    t,
  )
  const providers = (
    <SignInOptions
      callbackURL={callbackURL}
      errorCallbackURL={
        !isOAuth && intent === 'upload'
          ? buildSignInErrorCallback(params)
          : undefined
      }
      disabled={maintenance}
    />
  )

  return (
    <AuthCard
      mark
      title={title}
      sub={sub}
      footer={<PublicFooter variant="minimal" />}
    >
      {providerErrorMessage ? (
        <AuthAlert>{providerErrorMessage}</AuthAlert>
      ) : null}
      {maintenance && (
        <AuthMaintenanceNotice id={MAINTENANCE_NOTICE_ID}>
          {t('lp.maintenanceAuth')}
        </AuthMaintenanceNotice>
      )}

      {step.kind === 'email' && (
        <>
          {emailOpen ? (
            <SignInEmailForm
              defaultEmail={step.email}
              maintenance={maintenance}
              submission={submission}
              inputRef={emailInputRef}
              onSent={showCodeStep}
            />
          ) : (
            <>
              <AuthProviders>{providers}</AuthProviders>
              <AuthDivider>{t('signin.or')}</AuthDivider>
            </>
          )}
          <AuthFootnote>
            <AuthHint>{t('signin.otp.viewerOnly')}</AuthHint>
            <Button
              ref={toggleRef}
              type="button"
              variant="link"
              className={cn('min-h-11 text-sm', busyLinkClassName)}
              aria-disabled={sending || undefined}
              onClick={toggleEmail}
            >
              {emailOpen
                ? t('signin.email.collapse')
                : t('signin.email.toggle')}
            </Button>
          </AuthFootnote>
        </>
      )}

      {step.kind === 'code' && (
        <SignInCodeForm
          email={step.email}
          resent={step.resent}
          maintenance={maintenance}
          submission={submission}
          inputRef={codeInputRef}
          onVerified={() => {
            window.location.href = callbackURL
          }}
          onResent={() =>
            flushSync(() => setStep({ ...step, resent: step.resent + 1 }))
          }
          onChangeEmail={() => showEmailStep(step.email)}
        />
      )}
    </AuthCard>
  )
}

function SignInEmailForm({
  defaultEmail,
  maintenance,
  submission,
  inputRef,
  onSent,
}: {
  defaultEmail: string
  maintenance: boolean
  submission: Submission
  inputRef: React.RefObject<HTMLInputElement | null>
  onSent: (email: string) => void
}) {
  const { t } = useT()
  const problem = useProblemFocus()
  const { form, fields } = useForm(signInEmailFormSchema, {
    id: 'signin-email-form',
    defaultValue: { email: defaultEmail },
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onInput: problem.clear,
    onError({ error, intent }) {
      const [message] = error.fieldErrors.email ?? []
      if (message && submitFailed(intent))
        problem.show(inputRef.current, t(message))
    },
    onSubmit(event, { value, update }) {
      event.preventDefault()
      if (maintenance) return problem.say(t('lp.maintenanceAuth'))
      if (!submission.acquire('send')) return
      problem.clear()
      void authFailure(() => sendSignInOtp(value.email)).then((failure) => {
        submission.release()
        if (failure) flushSync(() => update({ error: sendCodeError(failure) }))
        else onSent(value.email)
      })
    },
  })
  const field = fields.email
  const error = field.errors?.[0]
  const formError = form.errors?.[0]
  const pending = submission.pending === 'send'
  return (
    <>
      {formError ? <AuthAlert>{t(formError)}</AuthAlert> : null}
      <form {...submission.formProps(form.props)}>
        <AuthFormStack>
          <Field data-invalid={error ? true : undefined}>
            <FieldLabel htmlFor="signin-email" className="sr-only">
              {t('signin.email.placeholder')}
            </FieldLabel>
            <Input
              ref={inputRef}
              id="signin-email"
              name={field.name}
              type="email"
              placeholder={t('signin.email.placeholder')}
              defaultValue={field.defaultValue}
              readOnly={pending}
              required
              autoComplete="email"
              aria-invalid={field.ariaInvalid}
              aria-describedby={field.ariaDescribedBy}
            />
            {error ? (
              <FieldError
                id={field.errorId}
                announce={false}
                className="text-left"
              >
                {t(error)}
              </FieldError>
            ) : null}
          </Field>
          <p role="status" className="sr-only">
            {problem.announcement}
          </p>
          <SubmitButton
            label={t('signin.otp.send')}
            pendingLabel={t('signin.otp.sending')}
            pending={pending}
            aria-disabled={maintenance || pending || undefined}
            aria-describedby={maintenance ? MAINTENANCE_NOTICE_ID : undefined}
          >
            <LastUsedBadge method="email" />
          </SubmitButton>
        </AuthFormStack>
      </form>
    </>
  )
}

function signInCopy(
  isOAuth: boolean,
  intent: ReturnType<typeof signInIntent>,
  providerError: string | null,
  t: ReturnType<typeof useT>['t'],
) {
  const title = isOAuth
    ? t('oa.signin.title')
    : intent === 'upload'
      ? t('signin.upload.title')
      : t('signin.title')
  const sub = isOAuth
    ? t('oa.signin.sub')
    : intent === 'upload'
      ? t('signin.upload.sub')
      : t('signin.sub')
  const providerErrorLower = providerError?.toLowerCase() ?? ''
  const getProviderErrorMessage = () => {
    if (!providerError) return null
    if (
      providerError.includes('AADSTS65001') ||
      providerErrorLower.includes('consent_required')
    ) {
      return t('signin.error.admin_consent')
    }
    if (providerErrorLower.includes('account_not_linked')) {
      return t('signin.error.account_not_linked')
    }
    return t('signin.error.generic')
  }
  const providerErrorMessage = getProviderErrorMessage()

  return { title, sub, providerErrorMessage }
}

const CODE_HINT_ID = 'signin-code-hint'

function codeHintText(
  t: ReturnType<typeof useT>['t'],
  email: string,
  resent: number,
) {
  return t(resent === 0 ? 'signin.otp.sentTo' : 'signin.otp.resentTo', {
    email,
  })
}

function SignInCodeHint({ email, resent }: { email: string; resent: number }) {
  const { t } = useT()
  const [before, after] = codeHintText(t, '{email}', resent).split('{email}')
  return (
    <AuthHint id={CODE_HINT_ID}>
      {before}
      <span className="wrap-break-word">{email}</span>
      {after}
    </AuthHint>
  )
}

function SignInCodeForm({
  email,
  resent,
  maintenance,
  submission,
  inputRef,
  onVerified,
  onResent,
  onChangeEmail,
}: {
  email: string
  resent: number
  maintenance: boolean
  submission: Submission
  inputRef: React.RefObject<HTMLInputElement | null>
  onVerified: () => void
  onResent: () => void
  onChangeEmail: () => void
}) {
  const { t } = useT()
  const resendRef = useRef<HTMLButtonElement>(null)
  const problem = useProblemFocus()
  const [resendError, setResendError] = useState<TKey | null>(null)
  const [locked, setLocked] = useState(false)
  const { form, fields, intent } = useForm(signInCodeFormSchema, {
    id: 'signin-code-form',
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onInput: problem.clear,
    onError({ error, intent: cause }) {
      const [message] = error.fieldErrors.code ?? []
      if (!message || !submitFailed(cause)) return
      if (message === LOCKED_OUT) problem.show(resendRef.current, t(message))
      else
        problem.show(inputRef.current, t(message), {
          select: message === 'signin.otp.invalid',
        })
    },
    onSubmit(event, { value, update }) {
      event.preventDefault()
      if (maintenance) return problem.say(t('lp.maintenanceAuth'))
      if (locked) return problem.show(resendRef.current, t(LOCKED_OUT))
      if (!submission.acquire('verify')) return
      problem.clear()
      setResendError(null)
      const name = email.split('@')[0] ?? email
      void authFailure(() => signInWithOtp(email, value.code, name)).then(
        (failure) => {
          if (!failure) return onVerified()
          submission.release()
          const error = verifyCodeError(failure)
          flushSync(() => {
            if (error.fieldErrors?.code?.[0] === LOCKED_OUT) setLocked(true)
            update({ error })
          })
        },
      )
    },
  })
  const resend = () => {
    if (!submission.acquire('resend')) return
    problem.clear()
    setResendError(null)
    void authFailure(() => sendSignInOtp(email)).then((failure) => {
      submission.release()
      if (failure)
        return setResendError(sendCodeError(failure).formErrors?.[0] ?? null)
      intent.reset()
      flushSync(() => setLocked(false))
      onResent()
      problem.show(inputRef.current, codeHintText(t, email, resent + 1))
    })
  }
  const field = fields.code
  const error = locked ? LOCKED_OUT : field.errors?.[0]
  const formError = form.errors?.[0] ?? resendError
  const verifying = submission.pending === 'verify'
  return (
    <>
      {formError ? <AuthAlert>{t(formError)}</AuthAlert> : null}
      <form {...submission.formProps(form.props)}>
        <AuthFormStack>
          <SignInCodeHint email={email} resent={resent} />
          <SignInCodeField
            inputRef={inputRef}
            name={field.name}
            errorId={field.errorId}
            error={error}
            readOnly={submission.pending !== null || locked}
          />
          <p role="status" className="sr-only">
            {problem.announcement}
          </p>
          <SubmitButton
            label={t('signin.otp.verify')}
            pendingLabel={t('signin.otp.verifying')}
            pending={verifying}
            aria-disabled={maintenance || locked || verifying || undefined}
            aria-describedby={idList(
              maintenance && MAINTENANCE_NOTICE_ID,
              locked && field.errorId,
            )}
          />
          <SignInCodeLinks
            resendRef={resendRef}
            pending={submission.pending}
            lockedBy={locked ? field.errorId : undefined}
            onResend={resend}
            onChangeEmail={onChangeEmail}
          />
        </AuthFormStack>
      </form>
    </>
  )
}

function idList(...ids: Array<string | false>) {
  return ids.filter(Boolean).join(' ') || undefined
}

function SignInCodeField({
  inputRef,
  name,
  errorId,
  error,
  readOnly,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  name: string
  errorId: string
  error: TKey | undefined
  readOnly: boolean
}) {
  const { t } = useT()
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor="signin-code" className="sr-only">
        {t('signin.otp.placeholder')}
      </FieldLabel>
      <Input
        ref={inputRef}
        id="signin-code"
        name={name}
        type="text"
        className="tracking-otp text-center indent-[var(--tracking-otp)] text-lg tabular-nums placeholder-shown:indent-0 placeholder-shown:tracking-normal"
        placeholder={t('signin.otp.placeholder')}
        onInput={(event) => {
          const digits = signInCodeDigits(event.currentTarget.value)
          if (digits !== event.currentTarget.value)
            event.currentTarget.value = digits
        }}
        readOnly={readOnly}
        required
        autoComplete="one-time-code"
        inputMode="numeric"
        pattern="[0-9]*"
        aria-invalid={error ? true : undefined}
        aria-describedby={idList(CODE_HINT_ID, Boolean(error) && errorId)}
      />
      {error ? (
        <FieldError id={errorId} announce={false} className="text-left">
          {t(error)}
        </FieldError>
      ) : null}
    </Field>
  )
}

function SignInCodeLinks({
  resendRef,
  pending,
  lockedBy,
  onResend,
  onChangeEmail,
}: {
  resendRef: React.RefObject<HTMLButtonElement | null>
  pending: PendingAction | null
  lockedBy: string | undefined
  onResend: () => void
  onChangeEmail: () => void
}) {
  const { t } = useT()
  const busy = pending !== null
  return (
    <AuthLinksRow>
      <Button
        ref={resendRef}
        type="button"
        variant="link"
        className={busyLinkClassName}
        aria-disabled={busy || undefined}
        aria-describedby={lockedBy}
        onClick={onResend}
      >
        {pending === 'resend'
          ? t('signin.otp.sending')
          : t('signin.otp.resend')}
      </Button>
      <Button
        type="button"
        variant="link"
        className={busyLinkClassName}
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) onChangeEmail()
        }}
      >
        {t('signin.otp.changeEmail')}
      </Button>
    </AuthLinksRow>
  )
}

export const meta = pageTitleMeta('signin.title')
