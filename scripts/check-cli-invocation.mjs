import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const ROOT = new URL('../', import.meta.url)
const CLI_INVOCATION = readFileSync(
  new URL('packages/contract/src/index.ts', ROOT),
  'utf8',
).match(/^export const CLI_INVOCATION = '([^']+)'/mu)?.[1]
if (!CLI_INVOCATION)
  throw new Error('Could not read CLI_INVOCATION from @artifactshare/contract')
const SURFACE = 'apps/web/app/lib/cli-reference-surface.generated.json'
const SCANNED = [
  'apps/web/app',
  'docs',
  'packages/cli/README.md',
  'packages/cli/skills',
  'packages/cli/src',
  'packages/contract/README.md',
  'packages/contract/src',
]
const SKIPPED = [
  /\.test\.[cm]?[jt]sx?$/u,
  /\.generated\./u,
  /^apps\/web\/app\/test\//u,
  /\.(png|jpe?g|webp|gif|svg|ico|woff2?|ttf|pdf|mp4|webm|zip|wasm)$/u,
]

export function cliTopLevelCommands(surface) {
  return [
    ...new Set(
      surface.commands
        .map((command) => command.path.split(' ')[0])
        .filter(Boolean),
    ),
  ].sort()
}

export function bareInvocationPattern(commands) {
  const names = commands
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('|')
  return new RegExp(`(?<![\\w@/.-])artifactshare (?:${names})(?![\\w-])`, 'gu')
}

export function findBareInvocations(path, content, pattern) {
  const findings = []
  content.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(pattern))
      findings.push({ path, line: index + 1, text: match[0] })
  })
  return findings
}

function scannedFiles() {
  return execFileSync('git', ['ls-files', '-z', '--', ...SCANNED], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
    .filter((path) => !SKIPPED.some((skip) => skip.test(path)))
}

function main() {
  const surface = JSON.parse(readFileSync(new URL(SURFACE, ROOT), 'utf8'))
  const pattern = bareInvocationPattern(cliTopLevelCommands(surface))
  const findings = scannedFiles().flatMap((path) =>
    findBareInvocations(
      path,
      readFileSync(new URL(path, ROOT), 'utf8'),
      pattern,
    ),
  )
  if (findings.length === 0) return
  for (const { path, line, text } of findings)
    console.error(
      `${path}:${line}: "${text}" runs only where the CLI is installed globally. Write "${text.replace(/^artifactshare/u, CLI_INVOCATION)}", or build it from CLI_INVOCATION in @artifactshare/contract.`,
    )
  process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
