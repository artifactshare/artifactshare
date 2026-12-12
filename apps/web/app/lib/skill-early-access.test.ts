import { parseSubmission } from '@conform-to/react/future'
import { describe, expect, test } from 'vitest'
import { validateForm } from './forms'
import { earlyAccessFormSchema } from './skill-early-access'

function validate(entries: Array<[string, string]>) {
  const form = new FormData()
  for (const [key, value] of entries) form.append(key, value)
  return validateForm(earlyAccessFormSchema, parseSubmission(form).payload)
}

describe('earlyAccessFormSchema', () => {
  test('keeps known choices in catalog order and trims the note', () => {
    expect(
      validate([
        ['workspaceId', ' ws1 '],
        ['useCases', 'reports'],
        ['useCases', 'tech-docs'],
        ['aiTools', 'claude'],
        ['note', '  hello  '],
      ]),
    ).toEqual({
      error: null,
      value: {
        workspaceId: 'ws1',
        useCases: ['tech-docs', 'reports'],
        aiTools: ['claude'],
        note: 'hello',
      },
    })
  })

  test('a blank note is stored as no note', () => {
    expect(
      validate([
        ['workspaceId', 'ws1'],
        ['useCases', 'other'],
        ['aiTools', 'other'],
        ['note', '   '],
      ]).value?.note,
    ).toBeNull()
  })

  test('names every missing or unknown field with its message key', () => {
    const { error, value } = validate([
      ['workspaceId', '  '],
      ['useCases', 'tech-docs'],
      ['useCases', 'spreadsheets'],
      ['note', 'x'.repeat(501)],
    ])
    expect(value).toBeUndefined()
    expect(error?.fieldErrors).toEqual({
      workspaceId: ['skillsEarlyAccess.error.workspace'],
      useCases: ['skillsEarlyAccess.error.invalid'],
      aiTools: ['skillsEarlyAccess.error.required'],
      note: ['skillsEarlyAccess.error.noteTooLong'],
    })
  })

  test('counts the note limit in characters, not UTF-16 units', () => {
    const answers: Array<[string, string]> = [
      ['workspaceId', 'ws1'],
      ['useCases', 'other'],
      ['aiTools', 'other'],
    ]
    expect(validate([...answers, ['note', '😀'.repeat(500)]]).error).toBeNull()
    expect(
      validate([...answers, ['note', '😀'.repeat(501)]]).error?.fieldErrors,
    ).toEqual({ note: ['skillsEarlyAccess.error.noteTooLong'] })
  })
})
