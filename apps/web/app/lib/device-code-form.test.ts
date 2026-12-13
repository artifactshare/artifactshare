import { parseSubmission } from '@conform-to/react/future'
import { describe, expect, test } from 'vitest'
import {
  cleanDeviceUserCode,
  deviceCodeFormSchema,
  formatDeviceUserCode,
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
    ['https://app.example/device?user_code=ab12-cd34', 'AB12CD34'],
    ['https://app.example/device?x=1&user_code=AB12CD34#top', 'AB12CD34'],
    ['https://app.example/device?user_code=ab12%2Dcd34', 'AB12CD34'],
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

  test('accepts a complete code or link', () => {
    expect(
      validateForm(deviceCodeFormSchema, submit('ab12-cd34')).value,
    ).toEqual({ code: 'AB12CD34' })
    expect(
      validateForm(
        deviceCodeFormSchema,
        submit('https://app.example/device?user_code=ab12-cd34'),
      ).value,
    ).toEqual({ code: 'AB12CD34' })
  })

  test.each(['', 'AB12', 'AB12-CD3'])('rejects the short code %j', (code) => {
    expect(
      validateForm(deviceCodeFormSchema, submit(code)).error?.fieldErrors,
    ).toEqual({ code: ['device.code.incomplete'] })
  })
})
