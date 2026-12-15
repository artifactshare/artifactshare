import { describe, expect, test } from 'vitest'
import { fakeGitHub } from '~/test/github-fixtures'
import {
  downloadGitHubFolder,
  gitHubFolderLabel,
  gitHubTreeUrl,
  parseGitHubFolder,
  resolveGitHubFolder,
} from './github-folder.server'

const MAIN = 'a'.repeat(40)
const TAGGED = 'b'.repeat(40)
const PEELED = 'c'.repeat(40)
const FEATURE = 'd'.repeat(40)
const LONG_NAME = `${'deep/'.repeat(24)}notes.md`

const github = fakeGitHub({
  'acme/skills': {
    head: MAIN,
    refs: {
      'refs/heads/main': MAIN,
      'refs/heads/feature/fast': FEATURE,
      'refs/tags/v1': TAGGED,
      'refs/tags/v1^{}': PEELED,
    },
    commits: {
      [MAIN]: [
        { path: 'README.md', content: '# Skills\n' },
        { path: 'skills/notes/', type: '5' },
        { path: 'skills/notes/SKILL.md', content: '---\nname: notes\n---\n' },
        { path: 'skills/notes/scripts/run.py', content: 'print(1)\n' },
        { path: 'skills/notes/link', type: '2' },
        { path: `skills/notes/${LONG_NAME}`, content: 'long\n' },
        { path: 'skills/notes-old/SKILL.md', content: 'old\n' },
      ],
    },
  },
})

describe('a folder label and its links', () => {
  test('labels a folder the way a person types it and links its commit', () => {
    const folder = {
      repository: 'acme/skills',
      path: 'skills/notes',
      ref: 'v1',
    }
    expect(gitHubFolderLabel(folder)).toBe('github:acme/skills/skills/notes@v1')
    expect(gitHubTreeUrl(folder, MAIN)).toBe(
      `https://github.com/acme/skills/tree/${MAIN}/skills/notes`,
    )
  })
})

describe('resolving the commit a folder is at', () => {
  test.each([
    ['github:acme/skills/skills/notes', MAIN, null],
    ['github:acme/skills/skills/notes@main', MAIN, 'main'],
    ['github:acme/skills@v1', PEELED, 'v1'],
    [`github:acme/skills@${TAGGED}`, TAGGED, TAGGED],
    [
      'https://github.com/acme/skills/tree/feature/fast/skills/notes',
      FEATURE,
      'feature/fast',
    ],
  ])('%s is at the commit its ref names', async (text, commit, ref) => {
    const resolved = await resolveGitHubFolder(
      parseGitHubFolder(text)!,
      github.fetcher,
    )
    expect(resolved).toMatchObject({ kind: 'ok', commit, folder: { ref } })
  })

  test('names a ref the repository does not have, and a repository GitHub does not serve', async () => {
    await expect(
      resolveGitHubFolder(
        parseGitHubFolder('github:acme/skills@v9')!,
        github.fetcher,
      ),
    ).resolves.toEqual({ kind: 'ref-not-found' })
    await expect(
      resolveGitHubFolder(
        parseGitHubFolder('github:acme/private')!,
        github.fetcher,
      ),
    ).resolves.toEqual({ kind: 'repository-unavailable' })
  })

  test.each([429, 403, 502])(
    'tells a GitHub that answered %i apart from a repository it does not serve',
    async (status) => {
      const busy = (async () =>
        new Response('', { status })) as unknown as typeof fetch
      await expect(
        resolveGitHubFolder(parseGitHubFolder('github:acme/skills')!, busy),
      ).resolves.toEqual({ kind: 'github-unreachable' })
      await expect(
        downloadGitHubFolder(
          { repository: 'acme/skills', path: '', ref: null },
          MAIN,
          busy,
        ),
      ).resolves.toEqual({ kind: 'github-unreachable' })
    },
  )
})

describe('downloading a folder at a commit', () => {
  test('keeps only the regular files inside the folder, with paths relative to it, long ones included', async () => {
    const downloaded = await downloadGitHubFolder(
      { repository: 'acme/skills', path: 'skills/notes', ref: null },
      MAIN,
      github.fetcher,
    )

    expect(downloaded.kind).toBe('ok')
    const files =
      downloaded.kind === 'ok'
        ? await Promise.all(
            downloaded.files.map(async (file) => [
              file.name,
              await file.text(),
            ]),
          )
        : []
    expect(files).toEqual([
      ['SKILL.md', '---\nname: notes\n---\n'],
      ['scripts/run.py', 'print(1)\n'],
      [LONG_NAME, 'long\n'],
    ])
  })

  test('takes the whole repository for the top folder', async () => {
    const downloaded = await downloadGitHubFolder(
      { repository: 'acme/skills', path: '', ref: null },
      MAIN,
      github.fetcher,
    )
    expect(
      downloaded.kind === 'ok' && downloaded.files.map((file) => file.name),
    ).toContain('README.md')
  })

  test('answers folder-not-found for a folder with no files', async () => {
    await expect(
      downloadGitHubFolder(
        { repository: 'acme/skills', path: 'skills/missing', ref: null },
        MAIN,
        github.fetcher,
      ),
    ).resolves.toEqual({ kind: 'folder-not-found' })
  })
})
