import { parseSubmission } from '@conform-to/react/future'
import { describe, expect, test } from 'vitest'
import { parseBotDisplayName } from './bot-account'
import { botCreateFormSchema, projectBotCreateFormSchema } from './bot-form'
import { validateForm } from './forms'

type Entries = ReadonlyArray<readonly [string, string]>

function submit(entries: Entries) {
  const form = new FormData()
  for (const [key, value] of entries) form.append(key, value)
  return parseSubmission(form).payload
}

const validate = (entries: Entries) =>
  validateForm(botCreateFormSchema, submit(entries))

describe('botCreateFormSchema', () => {
  test('keeps the name the server stores and the chosen project', () => {
    expect(
      validate([
        ['intent', 'create'],
        ['name', '  Deploy bot '],
        ['projectId', 'p1'],
      ]),
    ).toEqual({ error: null, value: { name: 'Deploy bot', projectId: 'p1' } })
  })

  test.each([
    ['an empty name', [['name', '']]],
    ['a name of spaces only', [['name', ' \t ']]],
    ['no name at all', []],
  ] as const)('%s asks for a name', (_, entries) => {
    expect(
      validate([...entries, ['projectId', 'p1']]).error?.fieldErrors,
    ).toEqual({ name: ['team.bots.add.nameRequired'] })
  })

  test('thirty characters fit, counted as the reader sees them, and one more does not', () => {
    expect(
      validate([
        ['name', '😀'.repeat(30)],
        ['projectId', 'p1'],
      ]).value?.name,
    ).toBe('😀'.repeat(30))
    expect(
      validate([
        ['name', 'a'.repeat(31)],
        ['projectId', 'p1'],
      ]).error?.fieldErrors,
    ).toEqual({ name: ['team.bots.add.nameTooLong'] })
  })

  test.each([
    'line\nbreak',
    'tab\there',
    'zero\u200bwidth',
    'joiner\u200dhere',
  ])('a name with a control or invisible character %j is refused', (name) => {
    expect(
      validate([
        ['name', name],
        ['projectId', 'p1'],
      ]).error?.fieldErrors,
    ).toEqual({ name: ['team.bots.add.nameInvalidCharacters'] })
  })

  test.each([
    '',
    ' ',
    'Deploy',
    'a'.repeat(31),
    'bad\u0007name',
    '\u304b\u3099',
  ])(
    'accepts %j exactly when the server rule does, with the same stored name',
    (name) => {
      const server = parseBotDisplayName(name)
      expect(
        validate([
          ['name', name],
          ['projectId', 'p1'],
        ]).value?.name,
      ).toBe('name' in server ? server.name : undefined)
    },
  )

  test('a missing project asks for one', () => {
    expect(validate([['name', 'Deploy']]).error?.fieldErrors).toEqual({
      projectId: ['team.bots.add.projectRequired'],
    })
  })
})

describe('projectBotCreateFormSchema', () => {
  const validateProject = (entries: Entries) =>
    validateForm(projectBotCreateFormSchema, submit(entries))

  test.each(['contributor', 'viewer'] as const)('keeps the %s role', (role) => {
    expect(
      validateProject([
        ['name', 'Deploy'],
        ['role', role],
      ]),
    ).toEqual({ error: null, value: { name: 'Deploy', role } })
  })

  test.each([
    ['another role', [['role', 'manager']]],
    ['no role', []],
  ] as const)('%s is refused', (_, entries) => {
    expect(
      validateProject([['name', 'Deploy'], ...entries]).error?.fieldErrors,
    ).toEqual({ role: ['project.bots.error.bot-role-invalid'] })
  })
})
