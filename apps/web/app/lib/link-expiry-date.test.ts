import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import {
  defaultLinkExpiryDate,
  linkExpiryBounds,
  localDaysUntil,
  resolveLinkExpiryDate,
  toLocalDateInputValue,
} from './link-expiry-date'
import {
  resolveLinkExpiry,
  type WorkspaceLinkPolicy,
} from './link-sharing-policy'

const DAY_MS = 24 * 60 * 60 * 1000

describe('link expiry date conversion', () => {
  test('stores the selected local date through its final millisecond', () => {
    const now = new Date(2026, 7, 1, 9).getTime()
    const result = resolveLinkExpiryDate('2026-08-18', null, now)
    expect(result.kind).toBe('ok')
    const local = new Date(result.kind === 'ok' ? result.expiresAt : '')
    expect([
      local.getFullYear(),
      local.getMonth() + 1,
      local.getDate(),
      local.getHours(),
      local.getMinutes(),
      local.getSeconds(),
      local.getMilliseconds(),
    ]).toEqual([2026, 8, 18, 23, 59, 59, 999])
  })

  test('renders a UTC timestamp as the viewer local date', () => {
    const timestamp = new Date(2026, 7, 18, 23, 59, 59, 999).toISOString()
    expect(toLocalDateInputValue(timestamp)).toBe('2026-08-18')
  })

  test('offers the last day of the maximum and sends the server cutoff on it', () => {
    const now = new Date(2026, 6, 20, 12).getTime()
    const { min, max } = linkExpiryBounds(90, now)
    expect(min).toBe('2026-07-20')
    expect(max).toBe(
      toLocalDateInputValue(new Date(now + 90 * DAY_MS).toISOString()),
    )
    const last = resolveLinkExpiryDate(max, 90, now)
    expect(last.kind).toBe('ok')
    const sent = last.kind === 'ok' ? Date.parse(last.expiresAt) : 0
    expect(sent).toBeLessThanOrEqual(now + 90 * DAY_MS)
    expect(toLocalDateInputValue(new Date(sent).toISOString())).toBe(max)
    expect(linkExpiryBounds(1, now).max).toBe('2026-07-21')
  })

  test('places the policy default on the day the server default expires', () => {
    const now = new Date(2026, 9, 18, 15).getTime()
    expect(defaultLinkExpiryDate(30, null, now)).toBe(
      toLocalDateInputValue(new Date(now + 30 * DAY_MS).toISOString()),
    )
    expect(defaultLinkExpiryDate(30, 30, now)).toBe(
      linkExpiryBounds(30, now).max,
    )
    expect(defaultLinkExpiryDate(null, null, now)).toBeNull()
  })

  test('rejects malformed, impossible, past, and beyond-maximum dates', () => {
    const now = new Date(2026, 1, 10, 9).getTime()
    for (const value of ['2026-02-30', 'not-a-date', '', null])
      expect(resolveLinkExpiryDate(value, null, now)).toEqual({
        kind: 'invalid',
        reason: 'format',
      })
    expect(resolveLinkExpiryDate('2026-02-09', null, now)).toEqual({
      kind: 'invalid',
      reason: 'past',
    })
    expect(resolveLinkExpiryDate('2026-02-10', 30, now).kind).toBe('ok')
    expect(resolveLinkExpiryDate('2026-03-13', 30, now)).toEqual({
      kind: 'invalid',
      reason: 'max',
    })
  })

  test('leaves ten minutes for a fast client clock on the last day', () => {
    const now = new Date(2026, 6, 20, 12).getTime()
    const last = resolveLinkExpiryDate(linkExpiryBounds(90, now).max!, 90, now)
    const sent = last.kind === 'ok' ? Date.parse(last.expiresAt) : 0
    const serverNow = (skew: number) => new Date(now - skew).toISOString()
    for (const skew of [0, 61_000, 9 * 60_000])
      expect(
        resolveLinkExpiry(
          policy(90, 90),
          new Date(sent).toISOString(),
          serverNow(skew),
        ).kind,
        `client ${skew} ms fast`,
      ).toBe('ok')
  })

  test('ends the maximum the day before when the cutoff falls just after midnight', () => {
    const justAfter = new Date(2026, 6, 20, 0, 5).getTime() - 90 * DAY_MS
    const afterAllowance = new Date(2026, 6, 20, 0, 15).getTime() - 90 * DAY_MS
    expect(linkExpiryBounds(90, justAfter).max).toBe('2026-07-19')
    expect(linkExpiryBounds(90, afterAllowance).max).toBe('2026-07-20')
    expect(defaultLinkExpiryDate(90, 90, justAfter)).toBe('2026-07-19')
    expect(resolveLinkExpiryDate('2026-07-20', 90, justAfter)).toEqual({
      kind: 'invalid',
      reason: 'max',
    })
  })

  test('counts calendar days to the chosen date', () => {
    const now = new Date(2026, 2, 7, 23, 30).getTime()
    expect(localDaysUntil('2026-03-07', now)).toBe(0)
    expect(localDaysUntil('2026-03-08', now)).toBe(1)
    expect(localDaysUntil('2026-04-06', now)).toBe(30)
  })
})

type ZoneCase = {
  now: number
  maxDays: number | null
  defaultDays: number | null
  stored: string[]
}

type ZoneResult = {
  min: string
  max: string | null
  defaultDate: string | null
  storedDates: Array<string | null>
  choices: Array<{
    date: string
    choice: ReturnType<typeof resolveLinkExpiryDate>
    sentDate: string | null
  }>
}

const moduleUrl = new URL('./link-expiry-date.ts', import.meta.url).href

const zoneScript = `
const m = await import(${JSON.stringify(moduleUrl)})
const cases = JSON.parse(process.argv[1])
const shift = (date, days) => {
  const [y, mo, d] = date.split('-').map(Number)
  const next = new Date(y, mo - 1, d + days)
  return [next.getFullYear(), next.getMonth() + 1, next.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0')).join('-')
}
console.log(JSON.stringify(cases.map(({ now, maxDays, defaultDays, stored }) => {
  const { min, max } = m.linkExpiryBounds(maxDays, now)
  const last = max ?? shift(min, 400)
  const dates = []
  for (let date = shift(min, -1); date <= shift(last, 1); date = shift(date, 1)) dates.push(date)
  return {
    min, max,
    defaultDate: m.defaultLinkExpiryDate(defaultDays, maxDays, now),
    storedDates: stored.map((value) => m.toLocalDateInputValue(value)),
    choices: dates.map((date) => {
      const choice = m.resolveLinkExpiryDate(date, maxDays, now)
      return { date, choice, sentDate: choice.kind === 'ok' ? m.toLocalDateInputValue(choice.expiresAt) : null }
    }),
  }
})))
`

function inZone(timeZone: string, cases: ZoneCase[]): ZoneResult[] {
  const output = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--no-warnings',
      '-e',
      zoneScript,
      JSON.stringify(cases),
    ],
    {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      env: { ...process.env, TZ: timeZone },
      encoding: 'utf8',
    },
  )
  return JSON.parse(output) as ZoneResult[]
}

function policy(
  maxDays: number | null,
  defaultDays: number | null,
): WorkspaceLinkPolicy {
  return {
    plan: 'team',
    linkSharingEnabled: true,
    linkExpiryDefaultDays: defaultDays,
    linkExpiryMaxDays: maxDays,
  }
}

const CLOCK_ALLOWANCE_MS = 10 * 60 * 1000

function nextDate(date: string): string {
  const next = new Date(`${date}T00:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return next.toISOString().slice(0, 10)
}

describe.each(['Asia/Tokyo', 'America/Los_Angeles', 'America/Santiago', 'UTC'])(
  'link expiry picker in %s',
  (timeZone) => {
    const instants = [
      '2026-03-07T07:59:30.000Z',
      '2026-03-08T09:30:00.000Z',
      '2026-04-05T03:30:00.000Z',
      '2026-09-06T04:30:00.000Z',
      '2026-10-31T15:00:30.000Z',
      '2026-11-01T08:10:00.000Z',
      '2026-12-13T14:59:59.000Z',
      '2026-12-13T15:00:00.000Z',
      '2026-12-31T23:59:30.000Z',
    ]
    const policies: Array<[number | null, number | null]> = [
      [1, 1],
      [30, 30],
      [90, 30],
      [null, 30],
      [null, null],
    ]
    const cases = instants.flatMap((iso) =>
      policies.map(([maxDays, defaultDays]) => {
        const now = Date.parse(iso)
        const nowIso = new Date(now).toISOString()
        const serverDefault = resolveLinkExpiry(
          policy(maxDays, defaultDays),
          undefined,
          nowIso,
        )
        const stored =
          maxDays === null
            ? []
            : [1, 6, 23].map((hours) =>
                new Date(
                  now - hours * 60 * 60 * 1000 + maxDays * DAY_MS,
                ).toISOString(),
              )
        if (serverDefault.kind === 'ok' && serverDefault.linkExpiresAt)
          stored.push(serverDefault.linkExpiresAt)
        return { now, maxDays, defaultDays, stored, nowIso }
      }),
    )
    const results = inZone(
      timeZone,
      cases.map(({ now, maxDays, defaultDays, stored }) => ({
        now,
        maxDays,
        defaultDays,
        stored,
      })),
    )

    test('evaluates the dates in the zone', () => {
      const midnightInTokyo = instants.indexOf('2026-12-13T15:00:00.000Z')
      expect(results[midnightInTokyo * policies.length]!.min).toBe(
        timeZone === 'Asia/Tokyo' ? '2026-12-14' : '2026-12-13',
      )
    })

    test('every date the picker allows is accepted by the server on that same day', () => {
      results.forEach((result, index) => {
        const { maxDays, defaultDays, nowIso } = cases[index]!
        for (const { date, choice, sentDate } of result.choices) {
          const inside =
            date >= result.min && (result.max === null || date <= result.max)
          expect(choice.kind, `${date} at ${nowIso}`).toBe(
            inside ? 'ok' : 'invalid',
          )
          if (choice.kind !== 'ok') continue
          expect(sentDate).toBe(date)
          expect(
            resolveLinkExpiry(
              policy(maxDays, defaultDays),
              choice.expiresAt,
              nowIso,
            ).kind,
            `${date} sent as ${choice.expiresAt} at ${nowIso}`,
          ).toBe('ok')
        }
      })
    })

    test('a client clock up to ten minutes fast still sends dates the server accepts', () => {
      results.forEach((result, index) => {
        const { maxDays, defaultDays, now } = cases[index]!
        for (const skew of [61_000, 5 * 60_000, CLOCK_ALLOWANCE_MS - 1000]) {
          const serverNow = new Date(now - skew).toISOString()
          for (const { date, choice } of result.choices) {
            if (choice.kind !== 'ok') continue
            expect(
              resolveLinkExpiry(
                policy(maxDays, defaultDays),
                choice.expiresAt,
                serverNow,
              ).kind,
              `${date} sent as ${choice.expiresAt}, server at ${serverNow}`,
            ).toBe('ok')
          }
        }
      })
    })

    test('the server default and shortened expiries display as valid choices', () => {
      results.forEach((result, index) => {
        const { maxDays, defaultDays, nowIso, stored } = cases[index]!
        const serverDefault = resolveLinkExpiry(
          policy(maxDays, defaultDays),
          undefined,
          nowIso,
        )
        const serverDefaultDate =
          serverDefault.kind === 'ok' && serverDefault.linkExpiresAt
            ? result.storedDates[stored.length - 1]!
            : null
        const allowanceCrossesMidnight =
          serverDefaultDate !== null &&
          result.max !== null &&
          serverDefaultDate > result.max
        if (serverDefaultDate !== null)
          expect(result.defaultDate, nowIso).toBe(
            allowanceCrossesMidnight ? result.max : serverDefaultDate,
          )
        if (allowanceCrossesMidnight)
          expect(nextDate(result.max!), nowIso).toBe(serverDefaultDate)
        const shortened = serverDefaultDate
          ? result.storedDates.slice(0, -1)
          : result.storedDates
        for (const date of [...shortened, result.defaultDate]) {
          if (date === null) continue
          expect(date >= result.min, `${date} at ${nowIso}`).toBe(true)
          if (result.max !== null)
            expect(date <= result.max, `${date} at ${nowIso}`).toBe(true)
        }
      })
    })
  },
)
