import { describe, expect, test } from 'vitest'
import { parseSkillManifest, skillFileMimeType } from './skill-manifest.server'

function skillMd(frontmatter: string, body = '# Release notes\n') {
  return `---\n${frontmatter}\n---\n${body}`
}

const VALID = skillMd(`name: release-notes
description: Write release notes from merged pull requests.`)

describe('parseSkillManifest', () => {
  test('reads name and description', () => {
    expect(parseSkillManifest(VALID)).toEqual({
      kind: 'ok',
      manifest: {
        name: 'release-notes',
        description: 'Write release notes from merged pull requests.',
      },
    })
  })

  test('accepts a skill that still declares its scripts the old way, ignoring the declarations', () => {
    const declared = skillMd(`name: release-notes
description: Write release notes from merged pull requests.
metadata:
  artifactshare:
    scripts:
      scripts/format.py: { kind: pure }
      scripts/missing.sh: remote`)
    expect(parseSkillManifest(declared)).toEqual(parseSkillManifest(VALID))
  })

  test('accepts CRLF line endings and a byte order mark', () => {
    const crlf = `﻿${VALID.replaceAll('\n', '\r\n')}`
    expect(parseSkillManifest(crlf).kind).toBe('ok')
  })

  test.each([
    ['no SKILL.md', undefined, 'the folder has no SKILL.md at its top level'],
    [
      'no frontmatter',
      '# Release notes\n',
      'it must start with YAML frontmatter between --- lines',
    ],
    [
      'unclosed frontmatter',
      '---\nname: notes\n',
      'it must start with YAML frontmatter between --- lines',
    ],
    [
      'invalid YAML',
      skillMd('name: [notes'),
      'its frontmatter is not valid YAML',
    ],
    [
      'a list as frontmatter',
      skillMd('- name'),
      'its frontmatter must be a mapping of keys to values',
    ],
    ['no name', skillMd('description: Notes.'), 'name is missing'],
    [
      'a name with spaces',
      skillMd('name: Release Notes\ndescription: Notes.'),
      'name "Release Notes" must be at most 64 lowercase letters, digits, and single hyphens',
    ],
    [
      'a name over 64 characters',
      skillMd(`name: ${'a'.repeat(65)}\ndescription: Notes.`),
      'must be at most 64 lowercase letters',
    ],
    ['no description', skillMd('name: notes'), 'description is missing'],
    [
      'a blank description',
      skillMd('name: notes\ndescription: "  "'),
      'description is missing',
    ],
    [
      'a description over 1024 characters',
      skillMd(`name: notes\ndescription: ${'d'.repeat(1025)}`),
      'description is longer than 1024 characters',
    ],
  ])(
    'rejects %s, naming SKILL.md and the problem',
    (_case, source, problem) => {
      const result = parseSkillManifest(source)
      expect(result).toMatchObject({ kind: 'invalid', path: 'SKILL.md' })
      expect(result.kind === 'invalid' && result.problem).toContain(problem)
    },
  )
})

test('stores a file of unknown type as text when it decodes as UTF-8', () => {
  expect(skillFileMimeType(new TextEncoder().encode('echo ok\n').buffer)).toBe(
    'text/plain; charset=utf-8',
  )
  expect(skillFileMimeType(new Uint8Array([0xff, 0xfe, 0x00]).buffer)).toBe(
    'application/octet-stream',
  )
})
