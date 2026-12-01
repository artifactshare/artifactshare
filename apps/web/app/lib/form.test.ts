import { expect, test } from 'vitest'
import { z } from 'zod'
import { parseForm, parseFormBody, stringValue } from './form'

const Schema = z.object({ intent: z.literal('go'), id: z.string().min(1) })

function formOf(entries: [string, string][]) {
  const form = new FormData()
  for (const [key, value] of entries) form.append(key, value)
  return form
}

test('stringValue keeps only non-empty strings', () => {
  expect(stringValue('a')).toBe('a')
  expect(stringValue('')).toBeNull()
  expect(stringValue(null)).toBeNull()
  expect(stringValue(new File([], 'f.txt'))).toBeNull()
})

test('parseForm returns the parsed fields', () => {
  expect(
    parseForm(
      formOf([
        ['intent', 'go'],
        ['id', 'a'],
      ]),
      Schema,
    ),
  ).toEqual({ intent: 'go', id: 'a' })
})

test.each([
  [
    'an unknown intent',
    [
      ['intent', 'nope'],
      ['id', 'a'],
    ],
  ],
  [
    'an empty required field',
    [
      ['intent', 'go'],
      ['id', ''],
    ],
  ],
  ['a missing required field', [['intent', 'go']]],
])('parseForm returns null for %s', (_label, entries) => {
  expect(parseForm(formOf(entries as [string, string][]), Schema)).toBeNull()
})

test('parseForm reads the first value of a repeated field, like FormData.get', () => {
  const form = formOf([
    ['intent', 'go'],
    ['id', 'first'],
    ['id', 'second'],
  ])
  expect(form.get('id')).toBe('first')
  expect(parseForm(form, Schema)).toEqual({ intent: 'go', id: 'first' })
})

test('parseForm rejects a file where a string is required', () => {
  const form = formOf([['intent', 'go']])
  form.append('id', new File(['x'], 'f.txt'))
  expect(parseForm(form, Schema)).toBeNull()
})

test('parseFormBody parses the request body once', async () => {
  const form = formOf([
    ['intent', 'go'],
    ['id', 'a'],
  ])
  const request = new Request('https://example.test/', {
    method: 'POST',
    body: form,
  })
  expect(await parseFormBody(request, Schema)).toEqual({
    intent: 'go',
    id: 'a',
  })
})
