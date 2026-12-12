import { parseSubmission } from '@conform-to/react/future'
import { describe, expect, test } from 'vitest'
import { validateForm } from './forms'
import { projectFormSchema } from './project-form'

function validate(entries: Array<[string, string]>) {
  const form = new FormData()
  for (const [key, value] of entries) form.append(key, value)
  return validateForm(projectFormSchema, parseSubmission(form).payload)
}

describe('projectFormSchema', () => {
  test('trims the name and description and keeps the chosen audience', () => {
    expect(
      validate([
        ['name', '  Launch  '],
        ['description', '  Plans  '],
        ['base_visibility', 'private'],
        ['workspace_default_role', 'viewer'],
      ]),
    ).toEqual({
      error: null,
      value: {
        name: 'Launch',
        description: 'Plans',
        base_visibility: 'private',
        workspace_default_role: 'viewer',
      },
    })
  })

  test.each([
    ['an empty name', ''],
    ['a name of spaces only', ' \t '],
  ])('%s asks for a name', (_, name) => {
    expect(validate([['name', name]]).error?.fieldErrors).toEqual({
      name: ['project.errorNameRequired'],
    })
  })

  test('a missing name asks for a name', () => {
    expect(validate([]).error?.fieldErrors).toEqual({
      name: ['project.errorNameRequired'],
    })
  })

  test('without a description, audience, or role, the project opens to the workspace and its members can post', () => {
    expect(
      validate([
        ['name', 'Launch'],
        ['description', '   '],
      ]).value,
    ).toEqual({
      name: 'Launch',
      description: null,
      base_visibility: 'workspace',
      workspace_default_role: 'contributor',
    })
  })

  test('cuts a name and a description sent past the limits the inputs enforce', () => {
    const { value } = validate([
      ['name', 'n'.repeat(121)],
      ['description', 'd'.repeat(501)],
    ])
    expect(value?.name).toBe('n'.repeat(120))
    expect(value?.description).toBe('d'.repeat(500))
  })

  test('unknown audience and role values fall back to the defaults', () => {
    expect(
      validate([
        ['name', 'Launch'],
        ['base_visibility', 'public'],
        ['workspace_default_role', 'manager'],
      ]).value,
    ).toMatchObject({
      base_visibility: 'workspace',
      workspace_default_role: 'contributor',
    })
  })
})
