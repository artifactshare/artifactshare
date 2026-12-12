import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import {
  bareInvocationPattern,
  cliTopLevelCommands,
  findBareInvocations,
} from './check-cli-invocation.mjs'

const pattern = bareInvocationPattern(['ai-tools', 'login', 'skill'])

test('cliTopLevelCommands lists each first word of the CLI surface once', () => {
  assert.deepEqual(
    cliTopLevelCommands({
      commands: [
        { path: '' },
        { path: 'skill init' },
        { path: 'skill publish' },
        { path: 'login' },
      ],
    }),
    ['login', 'skill'],
  )
})

test('a bare artifactshare command is reported with its line', () => {
  assert.deepEqual(
    findBareInvocations(
      'a.md',
      'intro\nRun `artifactshare skill init <name>`.\nnpm exec --yes --package=@artifactshare/cli -- artifactshare login',
      pattern,
    ),
    [
      { path: 'a.md', line: 2, text: 'artifactshare skill' },
      { path: 'a.md', line: 3, text: 'artifactshare login' },
    ],
  )
})

test('the npx invocation, package names, hosts and other words pass', () => {
  for (const text of [
    'npx --yes @artifactshare/cli skill init <name>',
    'npx --yes @artifactshare/cli ai-tools list',
    'https://artifactshare.com/skill',
    'packages/cli/skills/artifactshare/SKILL.md',
    'artifactshare-cli login',
    'the artifactshare CLI',
    'artifactshare ai-toolsx',
  ])
    assert.deepEqual(findBareInvocations('a.md', text, pattern), [], text)
})

test('the repository has no bare artifactshare command in user-facing text', () => {
  const result = spawnSync(
    process.execPath,
    ['scripts/check-cli-invocation.mjs'],
    { cwd: new URL('../', import.meta.url), encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
})
