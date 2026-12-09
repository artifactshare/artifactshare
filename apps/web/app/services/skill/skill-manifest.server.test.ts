import { describe, expect, test } from 'vitest'
import { parseSkillManifest, skillFileMimeType } from './skill-manifest.server'

const FOLDER = new Set([
  '/SKILL.md',
  '/references/style.md',
  '/scripts/format.py',
  '/scripts/fetch.sh',
  '/tools/count.mjs',
])

function skillMd(frontmatter: string, body = '# Release notes\n') {
  return `---\n${frontmatter}\n---\n${body}`
}

const VALID = skillMd(`name: release-notes
description: Write release notes from merged pull requests.
metadata:
  artifactshare:
    scripts:
      scripts/format.py: { kind: pure }
      ./scripts/fetch.sh: { kind: network, size: basic }`)

describe('parseSkillManifest', () => {
  test('reads name, description, and every script with its kind and size', () => {
    expect(parseSkillManifest(VALID, FOLDER)).toEqual({
      kind: 'ok',
      manifest: {
        name: 'release-notes',
        description: 'Write release notes from merged pull requests.',
        scripts: [
          { path: '/scripts/fetch.sh', kind: 'network', size: 'basic' },
          { path: '/scripts/format.py', kind: 'pure', size: 'lite' },
          { path: '/tools/count.mjs', kind: 'local', size: 'lite' },
        ],
      },
    })
  })

  test('stores an undeclared file in scripts/ or with a script extension as local', () => {
    const result = parseSkillManifest(
      skillMd('name: notes\ndescription: Notes.'),
      new Set(['/SKILL.md', '/scripts/README', '/lib/a.ts', '/notes.md']),
    )
    expect(result.kind === 'ok' && result.manifest.scripts).toEqual([
      { path: '/lib/a.ts', kind: 'local', size: 'lite' },
      { path: '/scripts/README', kind: 'local', size: 'lite' },
    ])
  })

  test.each(['scripts/hello.rb', 'scripts/report', 'scripts/format.PY'])(
    'refuses %s as pure because the server has no runtime for it, and accepts it as local',
    (script) => {
      const folder = new Set(['/SKILL.md', `/${script}`])
      const declared = (kind: string) =>
        skillMd(
          `name: notes\ndescription: Notes.\nmetadata:\n  artifactshare:\n    scripts:\n      ${script}: { kind: ${kind} }`,
        )

      expect(parseSkillManifest(declared('pure'), folder)).toEqual({
        kind: 'invalid',
        path: 'SKILL.md',
        problem: `${script} is declared pure, but the server runs a pure script only if its name ends in .py, .js, .mjs, .cjs, .ts, or .sh; rename it, or declare it local or network`,
      })
      expect(parseSkillManifest(declared('local'), folder).kind).toBe('ok')
    },
  )

  test('accepts CRLF line endings and a byte order mark', () => {
    const crlf = `﻿${VALID.replaceAll('\n', '\r\n')}`
    expect(parseSkillManifest(crlf, FOLDER).kind).toBe('ok')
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
    [
      'scripts as a list',
      skillMd(
        'name: notes\ndescription: Notes.\nmetadata:\n  artifactshare:\n    scripts: [scripts/format.py]',
      ),
      'metadata.artifactshare.scripts must map each script path to { kind, size }',
    ],
    [
      'a declared script missing from the folder',
      skillMd(
        'name: notes\ndescription: Notes.\nmetadata:\n  artifactshare:\n    scripts:\n      scripts/missing.py: { kind: pure }',
      ),
      'metadata.artifactshare.scripts declares scripts/missing.py, which is not a file in the folder',
    ],
    [
      'a declared script outside the folder',
      skillMd(
        'name: notes\ndescription: Notes.\nmetadata:\n  artifactshare:\n    scripts:\n      ../scripts/format.py: { kind: pure }',
      ),
      'declares ../scripts/format.py, which is not a file in the folder',
    ],
    [
      'a script declared as a bare kind',
      skillMd(
        'name: notes\ndescription: Notes.\nmetadata:\n  artifactshare:\n    scripts:\n      scripts/format.py: pure',
      ),
      'metadata.artifactshare.scripts.scripts/format.py must be a mapping with kind and optional size',
    ],
    [
      'an unknown kind',
      skillMd(
        'name: notes\ndescription: Notes.\nmetadata:\n  artifactshare:\n    scripts:\n      scripts/format.py: { kind: remote }',
      ),
      'scripts/format.py has unknown kind "remote"; use pure, network, or local',
    ],
    [
      'a missing kind',
      skillMd(
        'name: notes\ndescription: Notes.\nmetadata:\n  artifactshare:\n    scripts:\n      scripts/format.py: { size: lite }',
      ),
      'scripts/format.py has no kind; use pure, network, or local',
    ],
    [
      'an unknown size',
      skillMd(
        'name: notes\ndescription: Notes.\nmetadata:\n  artifactshare:\n    scripts:\n      scripts/format.py: { kind: pure, size: large }',
      ),
      'scripts/format.py has unknown size "large"; use lite or basic',
    ],
  ])(
    'rejects %s, naming SKILL.md and the problem',
    (_case, source, problem) => {
      const result = parseSkillManifest(source, FOLDER)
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
