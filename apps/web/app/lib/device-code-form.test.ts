import { parseSubmission } from '@conform-to/react/future'
import { describe, expect, test } from 'vitest'
import {
  cleanDeviceUserCode,
  deviceCodeFormSchema,
  formatDeviceUserCode,
  readPastedDeviceCode,
} from './device-code-form'
import { validateForm } from './forms'

function submit(code: string) {
  const form = new FormData()
  form.append('code', code)
  return parseSubmission(form).payload
}

describe('device user code', () => {
  test.each([
    ['ab12-cd34', 'AB12CD34'],
    [' ab12 cd34 ', 'AB12CD34'],
  ])('cleans %j', (input, code) => {
    expect(cleanDeviceUserCode(input)).toBe(code)
  })

  test.each([
    ['ab1', 'AB1'],
    ['ab12c', 'AB12-C'],
    ['ab12cd34ef', 'AB12-CD34'],
  ])('formats %j as it is typed', (input, display) => {
    expect(formatDeviceUserCode(input)).toBe(display)
  })

  test.each([
    ['https://app.example/device?user_code=ab12-cd34', 'AB12CD34'],
    ['https://app.example/device?x=1&user_code=AB12CD34#top', 'AB12CD34'],
    ['https://app.example/device?user_code=ab12%2Dcd34', 'AB12CD34'],
    [' https://other.example/device?user_code=GEJT8JFA. ', 'GEJT8JFA'],
    [
      'Open this URL in a browser to sign in:\nhttps://app.example/device?user_code=GEJT8JFA\n\nCode: GEJT8JFA\nWaiting for approval for profile "default"...',
      'GEJT8JFA',
    ],
  ])('reads the code of the pasted link %j', (pasted, code) => {
    expect(readPastedDeviceCode(pasted)).toEqual({ code, fromLink: true })
  })

  test.each([
    'https://app.example/device',
    'https://app.example/device?user_code=',
    'see https://app.example/device',
  ])('reads no code from the link %j', (pasted) => {
    expect(readPastedDeviceCode(pasted)).toEqual({ code: '', fromLink: true })
  })

  test.each([
    ['Code: GEJT8JFA', 'GEJT8JFA'],
    ['Code:GEJT-8JFA', 'GEJT8JFA'],
    ['Your code is GEJT-8JFA.', 'GEJT8JFA'],
    ['Enter GEJT8JFA in your terminal', 'GEJT8JFA'],
    ['code: gejt8jfa', 'GEJT8JFA'],
  ])('reads the code from the labelled paste %j', (pasted, code) => {
    expect(readPastedDeviceCode(pasted)).toEqual({ code, fromLink: false })
  })

  test.each(['GEJT8JFA', 'gejt-8jfa', 'GEJT 8JFA', 'AB12', ' ab12cd34 '])(
    'types a paste that fits, %j, as is',
    (pasted) => {
      expect(readPastedDeviceCode(pasted)).toBeNull()
    },
  )

  test('accepts a complete code', () => {
    expect(
      validateForm(deviceCodeFormSchema, submit('ab12-cd34')).value,
    ).toEqual({ code: 'AB12CD34' })
  })

  test.each(['', 'AB12', 'AB12-CD3'])('rejects the short code %j', (code) => {
    expect(
      validateForm(deviceCodeFormSchema, submit(code)).error?.fieldErrors,
    ).toEqual({ code: ['device.code.incomplete'] })
  })
})
