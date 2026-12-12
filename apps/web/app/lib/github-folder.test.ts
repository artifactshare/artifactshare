import { describe, expect, test } from 'vitest'
import { parseGitHubFolder } from './github-folder'

const FEATURE_CHOICES = [
  { ref: 'feature/fast/skills/notes', path: '' },
  { ref: 'feature/fast/skills', path: 'notes' },
  { ref: 'feature/fast', path: 'skills/notes' },
  { ref: 'feature', path: 'fast/skills/notes' },
]
const FEATURE_FOLDER =
  'https://github.com/acme/skills/tree/feature/fast/skills/notes'

describe('reading a GitHub folder from what a person pastes', () => {
  test.each([
    [
      'github:acme/skills/skills/notes',
      [{ path: 'skills/notes', ref: null }],
      'github:acme/skills/skills/notes',
    ],
    [
      '  github:acme/skills@v1  ',
      [{ path: '', ref: 'v1' }],
      'github:acme/skills@v1',
    ],
    [
      'github:acme/skills/skills/notes@feature/fast',
      [{ path: 'skills/notes', ref: 'feature/fast' }],
      'github:acme/skills/skills/notes@feature/fast',
    ],
    [
      'https://github.com/acme/skills',
      [{ path: '', ref: null }],
      'https://github.com/acme/skills',
    ],
    [
      'https://github.com/acme/skills.git',
      [{ path: '', ref: null }],
      'https://github.com/acme/skills',
    ],
    [FEATURE_FOLDER, FEATURE_CHOICES, FEATURE_FOLDER],
    [`${FEATURE_FOLDER}/`, FEATURE_CHOICES, FEATURE_FOLDER],
    [
      `${FEATURE_FOLDER}?tab=readme-ov-file#notes`,
      FEATURE_CHOICES,
      FEATURE_FOLDER,
    ],
    [
      'https://github.com/acme/skills/blob/feature/fast/skills/notes/SKILL.md',
      FEATURE_CHOICES,
      FEATURE_FOLDER,
    ],
    [
      'https://github.com/acme/skills/blob/main/SKILL.md?plain=1#L3',
      [{ ref: 'main', path: '' }],
      'https://github.com/acme/skills/tree/main',
    ],
    [
      'https://github.com/acme/skills/tree/main/skills/meeting%20notes',
      [
        { ref: 'main/skills/meeting notes', path: '' },
        { ref: 'main/skills', path: 'meeting notes' },
        { ref: 'main', path: 'skills/meeting notes' },
      ],
      'https://github.com/acme/skills/tree/main/skills/meeting%20notes',
    ],
  ])('%s', (text, choices, source) => {
    expect(parseGitHubFolder(text)).toEqual({
      repository: 'acme/skills',
      choices: choices.map((choice) => ({
        repository: 'acme/skills',
        ...choice,
      })),
      source,
    })
  })

  test.each([
    '',
    'acme/skills',
    'github:acme',
    'github:acme/skills/../secrets',
    'https://gitlab.com/acme/skills',
    'http://github.com/acme/skills',
    'https://github.com/acme/skills/blob/main/README.md',
    'https://github.com/acme/skills/blob/main',
    'https://github.com/acme/skills/tree',
    'https://github.com/acme/skills/tree/main/%E0%A4%A',
    'https://github.com/acme/skills/wiki/Home',
    'https://github.com/acme/sk ills',
  ])('refuses %s', (text) => {
    expect(parseGitHubFolder(text)).toBeNull()
  })
})
