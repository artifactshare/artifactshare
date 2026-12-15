import { describe, expect, test } from 'vitest'
import {
  resolveArtifactId,
  resolveSkillId,
  targetResolutionError,
} from './shared.js'

describe('execution URL resolution', () => {
  test.each(['a', 'l'])(
    'resolves new %s version hosts without fetching content',
    (kind) => {
      expect(
        resolveArtifactId(
          `https://${kind}-abc123def4--v-7631.artifactshareusercontent.com/path?t=ignored#part`,
        ),
      ).toBe('abc123def4')
      expect(
        resolveArtifactId(
          `https://${kind}-abc123def4--v-7631.usercontent.localhost:5174/path`,
        ),
      ).toBe('abc123def4')
    },
  )

  test.each([
    'https://artifactshare.com/a/abc123def4',
    'https://abc123def4.artifactshare.link/',
    'https://abc123def4--v-7631.artifactshare.link/index.html',
    'https://abc123def4--v-7631.sandbox.artifactshare.com/index.html',
  ])('preserves ID resolution for %s', (url) => {
    expect(resolveArtifactId(url)).toBe('abc123def4')
  })

  test.each([
    'a-abc123def4--v-7',
    'a-abc123def4--v-ff',
    'x-abc123def4--v-7631',
    `a-abc123def4--v-${'78'.repeat(24)}`,
  ])('rejects malformed new identity %s', (label) => {
    expect(
      resolveArtifactId(`https://${label}.artifactshareusercontent.com/`),
    ).toBeNull()
  })
})

describe('skill target resolution', () => {
  test.each([
    'abc123def4',
    'https://artifactshare.com/skills/abc123def4',
    'https://artifactshare.com/skills/abc123def4/',
    'https://artifactshare.com/skills/abc123def4/files/references/style.md',
    'https://artifactshare.com/a/abc123def4',
  ])('resolves the skill in %s', (input) => {
    expect(resolveSkillId(input)).toBe('abc123def4')
  })

  test.each([
    'https://artifactshare.com/skills',
    'https://artifactshare.com/skills/official/carbon',
    'https://artifactshare.com/skills/about',
    'weekly report',
  ])('refuses %s', (input) => {
    expect(resolveSkillId(input)).toBeNull()
  })

  test('only skill commands take a skill page URL', () => {
    expect(
      resolveArtifactId('https://artifactshare.com/skills/abc123def4'),
    ).toBeNull()
    expect(targetResolutionError('x', 'skill show')).toMatchObject({
      message: 'Skill target could not be resolved.',
      why: 'Skill show only accepts a skill ID or its /skills/<id> URL.',
    })
    expect(targetResolutionError('x', 'skill get', 'artifact')).toMatchObject({
      message: 'Artifact target could not be resolved.',
    })
  })
})
