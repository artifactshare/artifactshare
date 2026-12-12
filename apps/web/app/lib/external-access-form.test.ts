import { parseSubmission } from '@conform-to/react/future'
import { describe, expect, test } from 'vitest'
import {
  expiryPolicy,
  externalAccessFormSchema,
  linkExpiryFieldError,
  restoredExpiryDays,
} from './external-access-form'
import { validateForm } from './forms'
import {
  LINK_EXPIRY_MAX_DAYS,
  LINK_EXPIRY_MIN_DAYS,
} from './link-sharing-policy'

type Entries = ReadonlyArray<readonly [string, string]>

function validate(entries: Entries) {
  const form = new FormData()
  form.append('intent', 'update-external-access')
  for (const [key, value] of entries) form.append(key, value)
  return validateForm(externalAccessFormSchema, parseSubmission(form).payload)
}

function policyOf(entries: Entries) {
  const { value } = validate(entries)
  return value && expiryPolicy(value)
}

const INVALID = 'externalAccess.expiry.daysInvalid'

describe('externalAccessFormSchema', () => {
  test('days become the stored policy and No limit / No expiration become null', () => {
    expect(
      validate([
        ['defaultDays', '7'],
        ['maxDays', '30'],
        ['linkSharingEnabled', 'false'],
        ['linkSharingEnabled', 'true'],
      ]),
    ).toEqual({
      error: null,
      value: { defaultDays: 7, maxDays: 30 },
    })
    expect(
      policyOf([
        ['defaultDays', '7'],
        ['maxDays', '30'],
      ]),
    ).toEqual({ linkExpiryDefaultDays: 7, linkExpiryMaxDays: 30 })
    expect(
      policyOf([
        ['defaultUnlimited', 'true'],
        ['maxUnlimited', 'true'],
      ]),
    ).toEqual({ linkExpiryDefaultDays: null, linkExpiryMaxDays: null })
    expect(
      policyOf([
        ['defaultDays', '30'],
        ['maxUnlimited', 'true'],
        ['maxDays', '9'],
      ]),
    ).toEqual({ linkExpiryDefaultDays: 30, linkExpiryMaxDays: null })
  })

  test('the bounds are the policy bounds, inclusive', () => {
    expect(
      policyOf([
        ['defaultDays', String(LINK_EXPIRY_MIN_DAYS)],
        ['maxDays', String(LINK_EXPIRY_MAX_DAYS)],
      ]),
    ).toEqual({
      linkExpiryDefaultDays: LINK_EXPIRY_MIN_DAYS,
      linkExpiryMaxDays: LINK_EXPIRY_MAX_DAYS,
    })
    expect(
      validate([
        ['defaultDays', String(LINK_EXPIRY_MIN_DAYS - 1)],
        ['maxDays', String(LINK_EXPIRY_MAX_DAYS + 1)],
      ]).error?.fieldErrors,
    ).toEqual({ defaultDays: [INVALID], maxDays: [INVALID] })
  })

  test.each([
    ['empty', ''],
    ['zero', '0'],
    ['above a year', '400'],
    ['a fraction', '1.5'],
    ['an exponent', '1e2'],
    ['a sign', '+7'],
    ['words', 'abc'],
  ])('%s days are refused on the field that holds them', (_, days) => {
    expect(
      validate([
        ['defaultDays', '7'],
        ['maxDays', days],
      ]).error?.fieldErrors,
    ).toEqual({ maxDays: [INVALID] })
    expect(
      validate([
        ['defaultDays', days],
        ['maxUnlimited', 'true'],
      ]).error?.fieldErrors,
    ).toEqual({ defaultDays: [INVALID] })
  })

  test('a missing days field is refused unless its unlimited box is checked', () => {
    expect(validate([]).error?.fieldErrors).toEqual({
      defaultDays: [INVALID],
      maxDays: [INVALID],
    })
  })

  test('a default longer than the maximum is refused on the default', () => {
    expect(
      validate([
        ['defaultDays', '31'],
        ['maxDays', '30'],
      ]).error?.fieldErrors,
    ).toEqual({ defaultDays: ['externalAccess.expiry.defaultOverMax'] })
    expect(
      validate([
        ['defaultDays', '30'],
        ['maxDays', '30'],
      ]).error,
    ).toBeNull()
  })

  test('No expiration needs No limit and is refused on its own box', () => {
    expect(
      validate([
        ['defaultUnlimited', 'true'],
        ['maxDays', '30'],
      ]).error?.fieldErrors,
    ).toEqual({
      defaultUnlimited: ['externalAccess.expiry.defaultUnlimitedNeedsNoLimit'],
    })
  })

  test('an unexpected box value is unreadable, not a days problem', () => {
    expect(
      validate([
        ['defaultUnlimited', 'on'],
        ['maxUnlimited', 'true'],
      ]).error?.fieldErrors,
    ).toEqual({ defaultUnlimited: ['team.status.invalid'] })
  })
})

test.each([
  [
    'default',
    { linkExpiryDefaultDays: 0, linkExpiryMaxDays: 30 },
    'defaultDays',
    INVALID,
  ],
  [
    'max',
    { linkExpiryDefaultDays: 7, linkExpiryMaxDays: 0 },
    'maxDays',
    INVALID,
  ],
  [
    'relationship',
    { linkExpiryDefaultDays: 31, linkExpiryMaxDays: 30 },
    'defaultDays',
    'externalAccess.expiry.defaultOverMax',
  ],
  [
    'relationship',
    { linkExpiryDefaultDays: null, linkExpiryMaxDays: 30 },
    'defaultUnlimited',
    'externalAccess.expiry.defaultUnlimitedNeedsNoLimit',
  ],
] as const)(
  'the service field %s maps onto the field the form shows',
  (field, policy, name, message) => {
    expect(linkExpiryFieldError(field, policy)).toEqual({ name, message })
  },
)

describe('restoredExpiryDays', () => {
  test('a maximum turned back on starts at the longest allowed, so no default is over it', () => {
    expect(restoredExpiryDays('maxDays', '')).toBe(String(LINK_EXPIRY_MAX_DAYS))
  })

  test.each([
    ['', '30'],
    ['365', '30'],
    ['45', '30'],
    ['10', '10'],
    ['1', '1'],
    ['abc', '30'],
    ['0', '30'],
  ])('a default turned back on under maximum %j starts at %s', (max, days) => {
    expect(restoredExpiryDays('defaultDays', max)).toBe(days)
  })
})
