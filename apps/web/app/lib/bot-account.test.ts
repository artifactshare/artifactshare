import { describe, expect, test } from 'vitest'
import {
  BOT_EMAIL_DOMAIN,
  generateBotEmail,
  isReservedBotEmailDomain,
  parseBotDisplayName,
} from './bot-account'

describe('parseBotDisplayName', () => {
  test('trims and NFC-normalizes', () => {
    expect(parseBotDisplayName('  Deploy bot ')).toEqual({ name: 'Deploy bot' })
    // Combining ka + dakuten normalizes to precomposed ga.
    expect(parseBotDisplayName('が')).toEqual({ name: 'が' })
  })

  test('length is counted in code points after NFC (1..30), and an empty name is missing', () => {
    expect(parseBotDisplayName('')).toEqual({ issue: 'required' })
    expect(parseBotDisplayName('   ')).toEqual({ issue: 'required' })
    expect(parseBotDisplayName('a'.repeat(30))).toEqual({
      name: 'a'.repeat(30),
    })
    expect(parseBotDisplayName('a'.repeat(31))).toEqual({ issue: 'too-long' })
    // Astral characters count as one code point.
    expect(parseBotDisplayName('😀'.repeat(30))).toEqual({
      name: '😀'.repeat(30),
    })
  })

  test('rejects control (Cc) and format (Cf) characters', () => {
    expect(parseBotDisplayName('badname')).toEqual({
      issue: 'invalid-characters',
    })
    expect(parseBotDisplayName('bad\u200bname')).toEqual({
      issue: 'invalid-characters',
    })
    expect(parseBotDisplayName('bad\u200dname')).toEqual({
      issue: 'invalid-characters',
    })
  })

  test('case-differing names stay distinct values', () => {
    expect(parseBotDisplayName('Bot')).toEqual({ name: 'Bot' })
    expect(parseBotDisplayName('bot')).toEqual({ name: 'bot' })
  })
})

describe('generateBotEmail', () => {
  test('generates a lowercase local part under the reserved domain', () => {
    const email = generateBotEmail()
    expect(email.endsWith(`@${BOT_EMAIL_DOMAIN}`)).toBe(true)
    expect(email).toBe(email.toLowerCase())
    expect(email).toMatch(/^bot-[a-z0-9]{20}@/)
  })
})

describe('isReservedBotEmailDomain', () => {
  test('matches the whole .invalid TLD', () => {
    expect(isReservedBotEmailDomain('x@bots.artifactshare.invalid')).toBe(true)
    expect(isReservedBotEmailDomain('x@other.invalid')).toBe(true)
    expect(isReservedBotEmailDomain('x@invalid')).toBe(true)
    expect(isReservedBotEmailDomain('x@example.com')).toBe(false)
    expect(isReservedBotEmailDomain('x@invalid.test')).toBe(false)
    expect(isReservedBotEmailDomain('no-at-sign')).toBe(false)
  })
})
