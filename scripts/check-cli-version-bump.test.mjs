import assert from 'node:assert/strict'
import test from 'node:test'
import { validateCliVersionBump } from './check-cli-version-bump.mjs'

const manifest = (overrides = {}) => ({
  name: '@artifactshare/cli',
  version: '0.35.0',
  dependencies: { gunshi: '1.0.0' },
  devDependencies: { vitest: '4.0.0' },
  ...overrides,
})

const check = (changedPaths, head = manifest()) =>
  validateCliVersionBump({
    changedPaths,
    baseManifest: manifest(),
    headManifest: head,
  })

test('a shipped source change without a version bump fails and names the file', () => {
  const [error, ...rest] = check(['packages/cli/src/skill.ts'])
  assert.equal(rest.length, 0)
  assert.match(error, /above 0\.35\.0/)
  assert.match(error, /packages\/cli\/src\/skill\.ts/)
})

test('a shipped change passes once the version goes up', () => {
  for (const version of ['0.35.1', '0.36.0', '1.0.0'])
    assert.deepEqual(
      check(
        ['packages/cli/src/skill.ts', 'packages/cli/package.json'],
        manifest({ version }),
      ),
      [],
    )
})

test('a lower version does not count as a bump', () => {
  assert.equal(
    check(
      ['packages/cli/skills/artifactshare/SKILL.md'],
      manifest({ version: '0.34.9' }),
    ).length,
    1,
  )
})

test('tests, test helpers, the changelog, and test config ship nothing', () => {
  assert.deepEqual(
    check([
      'packages/cli/src/skill.test.ts',
      'packages/cli/src/test/helpers.ts',
      'packages/cli/CHANGELOG.md',
      'packages/cli/vitest.config.ts',
      'packages/cli/tsconfig.json',
      'packages/cli/scripts/smoke-package.mjs',
      'apps/web/app/root.tsx',
    ]),
    [],
  )
})

test('README, bundled skills, and build scripts ship', () => {
  for (const path of [
    'packages/cli/README.md',
    'packages/cli/skills/artifactshare/SKILL.md',
    'packages/cli/scripts/build-preview-client.mjs',
    'packages/cli/tsdown.config.ts',
  ])
    assert.equal(check([path]).length, 1, path)
})

test('package.json ships unless only devDependencies change', () => {
  const path = ['packages/cli/package.json']
  assert.deepEqual(
    check(path, manifest({ devDependencies: { vitest: '4.1.0' } })),
    [],
  )
  assert.equal(
    check(path, manifest({ dependencies: { gunshi: '1.1.0' } })).length,
    1,
  )
})
