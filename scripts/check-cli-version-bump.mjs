import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const CLI = 'packages/cli/'
const NOT_IN_NPM_TARBALL = [
  /\.test\.ts$/u,
  /^src\/test\//u,
  /^CHANGELOG\.md$/u,
  /^tsconfig\.json$/u,
  /^vitest\.config\.ts$/u,
  /^scripts\/smoke-package\.mjs$/u,
]
const PACKAGE_JSON = `${CLI}package.json`
const UNSHIPPED_MANIFEST_KEYS = new Set(['version', 'devDependencies'])

function changedManifestKeys(base, head) {
  const keys = new Set([...Object.keys(base), ...Object.keys(head)])
  return [...keys].filter(
    (key) => JSON.stringify(base[key]) !== JSON.stringify(head[key]),
  )
}

export function shippedChanges({ changedPaths, baseManifest, headManifest }) {
  return changedPaths.filter((path) => {
    if (!path.startsWith(CLI)) return false
    if (path === PACKAGE_JSON)
      return changedManifestKeys(baseManifest, headManifest).some(
        (key) => !UNSHIPPED_MANIFEST_KEYS.has(key),
      )
    const inside = path.slice(CLI.length)
    return !NOT_IN_NPM_TARBALL.some((pattern) => pattern.test(inside))
  })
}

function compareVersions(left, right) {
  const a = left.split('.').map(Number)
  const b = right.split('.').map(Number)
  for (let index = 0; index < 3; index++)
    if (a[index] !== b[index]) return a[index] - b[index]
  return 0
}

export function validateCliVersionBump({
  changedPaths,
  baseManifest,
  headManifest,
}) {
  const shipped = shippedChanges({ changedPaths, baseManifest, headManifest })
  if (shipped.length === 0) return []
  if (compareVersions(headManifest.version, baseManifest.version) > 0) return []
  return [
    `These changes ship in @artifactshare/cli, so raise packages/cli/package.json version above ${baseManifest.version} and add its packages/cli/CHANGELOG.md section; the merge to main publishes it:\n${shipped.map((path) => `  ${path}`).join('\n')}`,
  ]
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' })
}

function main() {
  const ci = /^(?:1|true)$/iu.test(process.env.CI ?? '')
  const requested =
    process.env.AGENT_RATCHET_BASE || (ci ? null : 'origin/main')
  if (!requested) {
    console.error(
      'CI must name the base; set AGENT_RATCHET_BASE to the pull request base sha or the merge group base sha',
    )
    process.exit(1)
  }
  const base = git(['merge-base', '--end-of-options', requested, 'HEAD']).trim()
  const changedPaths = git(['diff', '--name-only', base, 'HEAD', '--', CLI])
    .split('\n')
    .filter(Boolean)
  const errors = validateCliVersionBump({
    changedPaths,
    baseManifest: JSON.parse(git(['show', `${base}:${PACKAGE_JSON}`])),
    headManifest: JSON.parse(git(['show', `HEAD:${PACKAGE_JSON}`])),
  })
  for (const error of errors) console.error(error)
  if (errors.length > 0) process.exit(1)
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
}
