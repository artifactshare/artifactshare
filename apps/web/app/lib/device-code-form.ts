import { z } from 'zod'
import type { TKey } from '~/i18n/messages'

export const DEVICE_USER_CODE_LENGTH = 8

const INCOMPLETE_CODE = 'device.code.incomplete' satisfies TKey

export function cleanDeviceUserCode(input: string): string {
  return input.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
}

export function formatDeviceUserCode(input: string): string {
  const clean = cleanDeviceUserCode(input).slice(0, DEVICE_USER_CODE_LENGTH)
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean
}

export type PastedDeviceCode = { code: string; fromLink: boolean }

const LINK = /https?:\/\/[^\s<>"']+/gi

function linkCode(link: string): string {
  try {
    const code = new URL(link).searchParams.get('user_code') ?? ''
    return cleanDeviceUserCode(code).slice(0, DEVICE_USER_CODE_LENGTH)
  } catch {
    return ''
  }
}

function lastCodeRun(text: string): string {
  const runs = text
    .split(/[^A-Za-z0-9-]+/)
    .filter(
      (run) => cleanDeviceUserCode(run).length === DEVICE_USER_CODE_LENGTH,
    )
  const shown = runs.filter((run) => run === run.toUpperCase())
  return cleanDeviceUserCode(shown.at(-1) ?? runs.at(-1) ?? '')
}

export function readPastedDeviceCode(text: string): PastedDeviceCode | null {
  const links = text.match(LINK) ?? []
  const fromLink = links.length > 0
  const linked = links.map(linkCode).filter(Boolean).at(-1)
  if (linked) return { code: linked, fromLink }
  const bareLink = fromLink && text.trim() === links[0]
  if (!fromLink && cleanDeviceUserCode(text).length <= DEVICE_USER_CODE_LENGTH)
    return null
  return { code: bareLink ? '' : lastCodeRun(text), fromLink }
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
