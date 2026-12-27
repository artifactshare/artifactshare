import { EditorState, TextSelection } from 'prosemirror-state'
import { expect, test } from 'vitest'
import { indentItems } from './commands'
import {
  describedImage,
  parseMarkdown,
  parsePastedMarkdown,
  readImage,
} from './parse-markdown'
import { M, N, schema } from './schema'
import { blockMeaning, serializeMarkdown } from './serialize-markdown'

const SAMPLE = `---
title: Plan
---

Plan
====

A paragraph with *emphasis*, __strong__, \`code\`, and
a second line.  
A hard break, <https://example.com>, and ![chart](images/chart.png).

* one
* two
    1) nested
    2) items

- [ ] open
- [x] done

| A | B |
|---|:-:|
| 1 | 2 |

> quoted

~~~js
const x = 1
~~~

<details><summary>More</summary>

Inside.

</details>

[^note]: A note.
***
`

const blockWith = (state: EditorState, text: string) => {
  let found = -1
  state.doc.forEach((node, pos) => {
    if (found < 0 && node.textContent.includes(text)) found = pos
  })
  if (found < 0) throw new Error(`No block with ${text}`)
  return found
}

test.each([
  ['a document of every kind', SAMPLE],
  ['Windows line endings', SAMPLE.replaceAll('\n', '\r\n')],
  ['no final newline', '# Title'],
  ['only blank lines', ' \n\n '],
  ['nothing', ''],
  ['a full-width indent', '\u3000字下げ\n'],
])('gives back %s unchanged', (_name, source) => {
  expect(serializeMarkdown(parseMarkdown(source))).toBe(source)
})

test('an edit rewrites its own block and nothing else', () => {
  const state = EditorState.create({ doc: parseMarkdown(SAMPLE) })
  const at = blockWith(state, 'two') + 1
  expect(serializeMarkdown(state.tr.insertText('twenty-', at).doc)).toBe(
    SAMPLE.replace('* two', '* twenty-two'),
  )
})

test('typing something and taking it back restores the original text', () => {
  const state = EditorState.create({ doc: parseMarkdown(SAMPLE) })
  const at = blockWith(state, 'second line') + 1
  const typed = state.tr.insertText('x', at)
  expect(serializeMarkdown(typed.doc)).not.toBe(SAMPLE)
  expect(serializeMarkdown(typed.delete(at, at + 1).doc)).toBe(SAMPLE)
})

test.each([
  '# not a heading',
  '- not a list',
  '1. no',
  '*stars*',
  '<b>',
  '[a](b)',
])('text that looks like Markdown stays text: %s', (text) => {
  const doc = N.doc.create(null, N.paragraph.create(null, schema.text(text)))
  const back = parseMarkdown(serializeMarkdown(doc))
  expect(back.childCount).toBe(1)
  expect(blockMeaning(back.child(0))).toBe(blockMeaning(doc.child(0)))
})

test('bold that ends in Japanese punctuation is written so that it renders', () => {
  const bold = schema.text('「重要」', [M.strong.create()])
  const doc = N.doc.create(
    null,
    N.paragraph.create(null, [bold, schema.text('です')]),
  )
  const back = parseMarkdown(serializeMarkdown(doc)).child(0)
  expect(back.textContent).toBe('「重要」です')
})

test('indenting an item takes its children along', () => {
  const source = '- a\n- b\n  - c\n- d\n'
  const state = EditorState.create({ doc: parseMarkdown(source) })
  const pos = blockWith(state, 'b') + 1
  const selected = state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, pos)),
  )
  expect.assertions(1)
  indentItems(1)(selected, (tr) => {
    expect(serializeMarkdown(tr.doc)).toBe('- a\n  - b\n    - c\n- d\n')
  })
})

test('pasted blocks keep their own text inside another document', () => {
  const doc = parseMarkdown('Intro\n')
  const pasted = parsePastedMarkdown('* one\n* two\n\n| A |\n|---|\n| 1 |')
  const { tr } = EditorState.create({ doc })
  expect(serializeMarkdown(tr.insert(doc.content.size, pasted).doc)).toBe(
    'Intro\n\n* one\n* two\n\n| A |\n|---|\n| 1 |\n',
  )
})

test('an image description is read and written, brackets included', () => {
  const src = describedImage('![](images/a.png "Q3")', 'Sales [2026]')
  expect(src).toBe('![Sales \\[2026\\]](images/a.png "Q3")')
  expect(readImage(src)).toEqual({ alt: 'Sales [2026]', path: 'images/a.png' })
  expect(readImage('![a](<images/a b.png>)')?.path).toBe('images/a b.png')
  expect(readImage('text')).toBeNull()
})
