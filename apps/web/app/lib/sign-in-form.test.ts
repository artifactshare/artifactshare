import { parseSubmission } from '@conform-to/react/future'
import { describe, expect, test } from 'vitest'
import { validateForm } from './forms'
import {
  sendCodeError,
  signInCodeDigits,
  signInCodeFormSchema,
  signInEmailFormSchema,
  verifyCodeError,
} from './sign-in-form'

function submit(name: string, value: string) {
  const form = new FormData()
  form.append(name, value)
  return parseSubmission(form).payload
}

describe('signInEmailFormSchema', () => {
  test('trims a valid address', () => {
    expect(
      validateForm(signInEmailFormSchema, submit('email', ' a@example.com ')),
    ).toEqual({ error: null, value: { email: 'a@example.com' } })
  })

  test.each(['', 'not-an-email', 'a@'])('rejects %j inline', (email) => {
    expect(
      validateForm(signInEmailFormSchema, submit('email', email)).error
        ?.fieldErrors,
    ).toEqual({ email: ['signin.email.invalid'] })
  })
})

describe('signInCodeDigits', () => {
  test.each([
    ['123 456', '123456'],
    ['123-456', '123456'],
    ['12 34-56 7', '123456'],
    ['abc', ''],
  ])('filters %j before capping', (input, digits) => {
    expect(signInCodeDigits(input)).toBe(digits)
  })
})

describe('signInCodeFormSchema', () => {
  test.each(['123456', '123 456', '123-456'])('accepts %j', (code) => {
    expect(
      validateForm(signInCodeFormSchema, submit('code', code)).value,
    ).toEqual({ code: '123456' })
  })

  test.each(['', '12345', '1234567', '12a456'])('rejects %j', (code) => {
    expect(
      validateForm(signInCodeFormSchema, submit('code', code)).error
        ?.fieldErrors,
    ).toEqual({ code: ['signin.otp.incomplete'] })
  })
})

describe('auth failures', () => {
  test.each([
    [{ status: 400, code: 'INVALID_OTP' }, { code: ['signin.otp.invalid'] }],
    [{ status: 400, code: 'OTP_EXPIRED' }, { code: ['signin.otp.invalid'] }],
    [
      { status: 403, code: 'TOO_MANY_ATTEMPTS' },
      { code: ['signin.otp.tooManyAttempts'] },
    ],
  ])('verify %j belongs to the code field', (failure, fieldErrors) => {
    expect(verifyCodeError(failure)).toEqual({ fieldErrors })
  })

  test.each([
    [{ status: 429 }, 'signin.error.rateLimited'],
    ['offline' as const, 'signin.error.generic'],
    [{ status: 500 }, 'signin.error.generic'],
  ])('verify %j is a form error', (failure, message) => {
    expect(verifyCodeError(failure)).toEqual({ formErrors: [message] })
  })

  test('send maps an invalid address to the email field', () => {
    expect(sendCodeError({ status: 400, code: 'INVALID_EMAIL' })).toEqual({
      fieldErrors: { email: ['signin.email.invalid'] },
    })
    expect(sendCodeError({ status: 429 })).toEqual({
      formErrors: ['signin.error.rateLimited'],
    })
  })
})
