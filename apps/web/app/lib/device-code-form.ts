import { z } from 'zod'
import type { TKey } from '~/i18n/messages'

export const DEVICE_USER_CODE_LENGTH = 8

const INCOMPLETE_CODE = 'device.code.incomplete' satisfies TKey

function decodeParam(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function cleanDeviceUserCode(input: string): string {
  const fromLink = /[?&]user_code=([^&#\s]*)/i.exec(input)?.[1]
  const code = fromLink === undefined ? input : decodeParam(fromLink)
  return code.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
}

export function formatDeviceUserCode(input: string): string {
  const clean = cleanDeviceUserCode(input).slice(0, DEVICE_USER_CODE_LENGTH)
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean
}

export const deviceCodeFormSchema = z.object({
  code: z
    .string({ error: INCOMPLETE_CODE })
    .transform((input) =>
      cleanDeviceUserCode(input).slice(0, DEVICE_USER_CODE_LENGTH),
    )
    .pipe(
      z.string().length(DEVICE_USER_CODE_LENGTH, { error: INCOMPLETE_CODE }),
    ),
})
