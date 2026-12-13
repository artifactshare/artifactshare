import type { FormError } from '@conform-to/react/future'
import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import type { AuthFetchResult } from '~/lib/auth-client'

const SIGN_IN_CODE_LENGTH = 6

const INVALID_EMAIL = 'signin.email.invalid' satisfies TKey
const INCOMPLETE_CODE = 'signin.otp.incomplete' satisfies TKey

export const signInEmailFormSchema = z.object({
  email: z
    .string({ error: INVALID_EMAIL })
    .trim()
    .pipe(z.email({ error: INVALID_EMAIL })),
})

export function signInCodeDigits(input: string): string {
  return input.replace(/\D/g, '').slice(0, SIGN_IN_CODE_LENGTH)
}

export const signInCodeFormSchema = z.object({
  code: z
    .string({ error: INCOMPLETE_CODE })
    .transform((input) => input.replace(/[\s-]/g, ''))
    .pipe(
      z.string().regex(new RegExp(`^\\d{${SIGN_IN_CODE_LENGTH}}$`), {
        error: INCOMPLETE_CODE,
      }),
    ),
})

type SignInFormError = Partial<FormError<TKey[]>>
type AuthFailure = NonNullable<AuthFetchResult['error']> | 'offline'

function sharedFailure(failure: AuthFailure): SignInFormError {
  if (failure !== 'offline' && failure.status === 429)
    return { formErrors: ['signin.error.rateLimited'] }
  return { formErrors: ['signin.error.generic'] }
}

export function sendCodeError(failure: AuthFailure): SignInFormError {
  if (failure !== 'offline' && failure.code === 'INVALID_EMAIL')
    return { fieldErrors: { email: [INVALID_EMAIL] } }
  return sharedFailure(failure)
}

export function verifyCodeError(failure: AuthFailure): SignInFormError {
  if (failure === 'offline') return sharedFailure(failure)
  if (failure.code === 'TOO_MANY_ATTEMPTS')
    return { fieldErrors: { code: ['signin.otp.tooManyAttempts'] } }
  if (failure.code === 'INVALID_OTP' || failure.code === 'OTP_EXPIRED')
    return { fieldErrors: { code: ['signin.otp.invalid'] } }
  return sharedFailure(failure)
}
