import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, test } from 'vitest'
import {
  expectFailure,
  expectSuccess,
  pathExists,
  run,
} from './test/helpers.js'

/** Install writes the bundled file through unchanged, so comparing against the
 * source is what actually verifies the install. Asserting its wording here
 * only restated the source and broke on every edit to the skill. */
const bundled = (file: 'SKILL.md') =>
  readFile(
    join(import.meta.dirname, '..', 'skills', 'artifactshare', file),
    'utf8',
  )

let workDir: string
let homeDir: string

const isolation = () => ({
  HOME: homeDir,
  ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
})

const cli = (args: string[]) => run(args, isolation(), { cwd: workDir })

const runSkills = (args: string[]) =>
  run(['ai-tools', ...args, '--json'], isolation(), { cwd: workDir })

const userCodexSkillPath = () =>
  join(homeDir, '.agents', 'skills', 'artifactshare', 'SKILL.md')
const userClaudeSkillPath = () =>
  join(homeDir, '.claude', 'skills', 'artifactshare', 'SKILL.md')
const codexSkillPath = () =>
  join(workDir, '.agents', 'skills', 'artifactshare', 'SKILL.md')
const claudeSkillPath = () =>
  join(workDir, '.claude', 'skills', 'artifactshare', 'SKILL.md')
const cursorRulePath = () =>
  join(workDir, '.cursor', 'skills', 'artifactshare', 'SKILL.md')
const userCursorSkillPath = () =>
  join(homeDir, '.cursor', 'skills', 'artifactshare', 'SKILL.md')

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'artifactshare-cli-skills-work-'))
  workDir = await realpath(workDir)
  homeDir = await mkdtemp(join(tmpdir(), 'artifactshare-cli-skills-home-'))
})

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true })
  await rm(homeDir, { recursive: true, force: true })
})

test('the old skills name still runs ai-tools commands', async () => {
  expectSuccess(
    cli(['skills', 'install', '--tool', 'codex', '--json']),
    'ai-tools install',
  )
  assert.equal(
    await readFile(codexSkillPath(), 'utf8'),
    await bundled('SKILL.md'),
  )
  const viaAlias = expectSuccess(
    cli(['--profile', 'default', 'skills', 'list', '--json']),
    'ai-tools list',
  )
  const canonical = expectSuccess(
    cli(['--profile', 'default', 'ai-tools', 'list', '--json']),
    'ai-tools list',
  )
  assert.deepEqual(viaAlias.data, canonical.data)
  assert.equal(
    cli(['skills', 'ensure', '--help']).stdout,
    cli(['ai-tools', 'ensure', '--help']).stdout,
  )
  assert.equal(
    cli(['skills', '--help']).stdout,
    cli(['ai-tools', '--help']).stdout,
  )
})

test('help lists ai-tools apart from skill and hides the old skills name', () => {
  const help = cli(['--help']).stdout
  const commands = [...help.matchAll(/^ {2}([a-z-]+) \[OPTIONS\]/gm)].map(
    (match) => match[1],
  )
  assert.ok(commands.includes('ai-tools'))
  assert.ok(commands.includes('skill'))
  assert.ok(!commands.includes('skills'))
  assert.match(
    help,
    /ai-tools \[OPTIONS\] +Install the Artifact Share skill into AI tools/,
  )
  assert.match(
    help,
    /skill \[OPTIONS\] +Read, publish, and set defaults for your workspace's skills/,
  )
})

test('ai-tools install writes managed skill files for each tool', async () => {
  const payload = expectSuccess(
    runSkills([
      'install',
      '--tool',
      'codex',
      '--tool',
      'claude',
      '--tool',
      'cursor',
    ]),
    'ai-tools install',
  )
  assert.equal(payload.data.dry_run, false)
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [
      ['codex', 'project', 'installed'],
      ['claude', 'project', 'installed'],
      ['cursor', 'project', 'installed'],
    ],
  )
  const codexSkill = await readFile(codexSkillPath(), 'utf8')
  const linkedContent = await Promise.all(
    [...codexSkill.matchAll(/\]\((references\/[^)]+)\)/g)].map((match) =>
      readFile(join(dirname(codexSkillPath()), match[1]!), 'utf8'),
    ),
  )
  const skillContent = [codexSkill, ...linkedContent].join('\n')
  assert.equal(codexSkill, await bundled('SKILL.md'))
  assert.ok(skillContent.includes('as でアップして'))
  assert.ok(skillContent.includes('as に上げて'))
  assert.ok(skillContent.includes('bare English "as" alone is not'))
  assert.ok(skillContent.includes('Do not use this skill just because'))
  assert.ok(skillContent.includes('Claude Artifact is'))
  assert.ok(
    skillContent.includes('Honor an explicit user request to use CLI or MCP'),
  )
  assert.ok(skillContent.includes('before selecting the default'))
  assert.ok(skillContent.includes('do not run `share --artifact-id`'))
  assert.ok(skillContent.includes('share <path> --key <key> --json'))
  assert.ok(skillContent.includes('give the user `data.artifact.url`'))
  assert.ok(skillContent.includes('Do not rerun `share`'))
  assert.ok(skillContent.includes('--scope user --json'))
  assert.ok(skillContent.includes('--scope effective --json'))
  assert.ok(skillContent.includes('policy agreed by all participants'))
  assert.ok(skillContent.includes('open <artifact-id-or-url> --json'))
  assert.ok(skillContent.includes('edit <artifact-id-or-url> --title'))
  assert.ok(skillContent.includes('delete <artifact-id-or-url> --json'))
  assert.ok(skillContent.includes('logout --profile <name> --json'))
  assert.ok(skillContent.includes('profiles delete <name> --json'))
  assert.ok(skillContent.includes('https://artifactshare.com/settings/tokens'))
  assert.ok(
    skillContent.includes(
      'remote MCP for source text in chat or a temporary sandbox',
    ),
  )
  assert.ok(skillContent.includes('--agent'))
  assert.ok(skillContent.includes('--quote'))
  assert.ok(skillContent.includes('--include versions'))
  assert.ok(skillContent.includes('data.content'))
  assert.ok(skillContent.includes('data.version_id'))
  assert.ok(skillContent.includes('ai-tools ensure'))
  assert.ok(!skillContent.includes('@artifactshare/cli@'))
  assert.equal(await readFile(claudeSkillPath(), 'utf8'), codexSkill)
  const cursorRule = await readFile(cursorRulePath(), 'utf8')
  assert.equal(cursorRule, await bundled('SKILL.md'))
})

test('ai-tools install --scope user writes under the home directory', async () => {
  const payload = expectSuccess(
    runSkills(['install', '--tool', 'codex', '--scope', 'user']),
    'ai-tools install',
  )
  const target = payload.data.targets[0]
  assert.equal(target.scope, 'user')
  const path = join(homeDir, '.agents', 'skills', 'artifactshare', 'SKILL.md')
  assert.equal(target.path, path)
  assert.ok(await pathExists(path))
})

test('ai-tools install --tool cursor --scope project writes the skill folder and keeps .cursor on remove', async () => {
  const payload = expectSuccess(
    runSkills(['install', '--tool', 'cursor', '--scope', 'project']),
    'ai-tools install',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [['cursor', 'project', 'installed']],
  )
  const rule = await readFile(cursorRulePath(), 'utf8')
  assert.equal(rule, await bundled('SKILL.md'))
  assert.ok(!(await pathExists(userCursorSkillPath())))

  const removed = expectSuccess(
    runSkills(['remove', '--tool', 'cursor', '--scope', 'project']),
    'ai-tools remove',
  )
  assert.equal(removed.data.targets[0].action, 'removed')
  assert.ok(!(await pathExists(cursorRulePath())))
  assert.ok(await pathExists(join(workDir, '.cursor')))
})

test('ai-tools install --tool cursor --scope user writes SKILL.md under home', async () => {
  const payload = expectSuccess(
    runSkills(['install', '--tool', 'cursor', '--scope', 'user']),
    'ai-tools install',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [['cursor', 'user', 'installed']],
  )
  const skill = await readFile(userCursorSkillPath(), 'utf8')
  assert.equal(skill, await bundled('SKILL.md'))
  assert.ok(!(await pathExists(cursorRulePath())))
})

test('ai-tools install --dry-run reports the plan without writing', async () => {
  const payload = expectSuccess(
    runSkills(['install', '--tool', 'codex', '--dry-run']),
    'ai-tools install',
  )
  assert.equal(payload.data.dry_run, true)
  assert.equal(payload.data.targets[0].action, 'installed')
  assert.ok(!(await pathExists(join(workDir, '.agents'))))
})

test('ai-tools install rejects missing or unknown --tool and bad --scope', async () => {
  expectFailure(runSkills(['install']), {
    command: 'ai-tools install',
    code: 'validation_failed',
  })
  expectFailure(runSkills(['install', '--tool', 'emacs']), {
    command: 'ai-tools install',
    code: 'validation_failed',
  })
  expectFailure(
    runSkills(['install', '--tool', 'codex', '--scope', 'global']),
    {
      command: 'ai-tools install',
      code: 'validation_failed',
    },
  )
})

test('ai-tools update and remove reject blank filters instead of widening', async () => {
  expectFailure(runSkills(['remove', '--tool', ' ']), {
    command: 'ai-tools remove',
    code: 'validation_failed',
  })
})

test('ai-tools install never overwrites an unmanaged file without --force', async () => {
  await mkdir(join(workDir, '.cursor', 'skills', 'artifactshare'), {
    recursive: true,
  })
  await writeFile(cursorRulePath(), 'my own rule\n')

  const payload = expectFailure(
    runSkills(['install', '--tool', 'codex', '--tool', 'cursor']),
    { command: 'ai-tools install', code: 'skill_update_conflict' },
  )
  assert.equal(
    payload.error.details.path,
    join('.cursor', 'skills', 'artifactshare', 'SKILL.md'),
  )
  assert.equal(await readFile(cursorRulePath(), 'utf8'), 'my own rule\n')
  assert.ok(
    !(await pathExists(codexSkillPath())),
    'a conflict blocks every target',
  )

  const forced = expectSuccess(
    runSkills(['install', '--tool', 'cursor', '--force']),
    'ai-tools install',
  )
  assert.equal(forced.data.targets[0].action, 'updated')
  assert.ok(
    (await readFile(cursorRulePath(), 'utf8')).includes('artifactshare-skill'),
  )
})

test('ai-tools install is unchanged when the same version is already installed', async () => {
  expectSuccess(runSkills(['install', '--tool', 'codex']), 'ai-tools install')
  const payload = expectSuccess(
    runSkills(['install', '--tool', 'codex']),
    'ai-tools install',
  )
  assert.equal(payload.data.targets[0].action, 'unchanged')
})

test('ai-tools ensure installs missing and updates outdated managed skills', async () => {
  const installed = expectSuccess(
    runSkills(['ensure', '--tool', 'codex']),
    'ai-tools ensure',
  )
  assert.equal(installed.data.targets[0].action, 'installed')
  const original = await readFile(codexSkillPath(), 'utf8')
  await writeLegacySkill(
    codexSkillPath(),
    original.replace(/version: \d+/, 'version: 0'),
  )

  const updated = expectSuccess(
    runSkills(['ensure', '--tool', 'codex']),
    'ai-tools ensure',
  )
  assert.equal(updated.data.targets[0].action, 'updated')
  assert.equal(await readFile(codexSkillPath(), 'utf8'), original)

  const unchanged = expectSuccess(
    runSkills(['ensure', '--tool', 'codex']),
    'ai-tools ensure',
  )
  assert.equal(unchanged.data.targets[0].action, 'unchanged')
})

test('ai-tools ensure --tool auto detects Claude Code projects', async () => {
  await mkdir(join(workDir, '.claude'))

  const payload = expectSuccess(
    runSkills(['ensure', '--tool', 'auto']),
    'ai-tools ensure',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [['claude', 'user', 'installed']],
  )
  assert.ok(await pathExists(userClaudeSkillPath()))
  assert.ok(!(await pathExists(claudeSkillPath())))
  assert.ok(!(await pathExists(codexSkillPath())))
})

test('ai-tools ensure --tool auto detects Cursor projects', async () => {
  await mkdir(join(workDir, '.cursor'))

  const payload = expectSuccess(
    runSkills(['ensure', '--tool', 'auto']),
    'ai-tools ensure',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [['cursor', 'user', 'installed']],
  )
  assert.ok(await pathExists(userCursorSkillPath()))
  assert.ok(!(await pathExists(cursorRulePath())))
})

test('ai-tools ensure --tool auto updates outdated user skills explicitly', async () => {
  await mkdir(join(workDir, '.claude'))
  const installed = expectSuccess(
    runSkills(['ensure', '--tool', 'auto']),
    'ai-tools ensure',
  )
  assert.equal(installed.data.targets[0].action, 'installed')
  const original = await readFile(userClaudeSkillPath(), 'utf8')
  await writeLegacySkill(
    userClaudeSkillPath(),
    original.replace(/version: \d+/, 'version: 0'),
  )

  const updated = expectSuccess(
    runSkills(['ensure', '--tool', 'auto']),
    'ai-tools ensure',
  )
  assert.equal(updated.data.targets[0].action, 'updated')
  assert.equal(await readFile(userClaudeSkillPath(), 'utf8'), original)
})

test('ai-tools ensure --tool auto detects Codex and installs Cursor user skill when .cursor exists', async () => {
  await mkdir(join(workDir, '.codex'))
  await mkdir(join(workDir, '.cursor'))

  const payload = expectSuccess(
    runSkills(['ensure', '--tool', 'auto']),
    'ai-tools ensure',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [
      ['codex', 'user', 'installed'],
      ['cursor', 'user', 'installed'],
    ],
  )
  assert.ok(await pathExists(userCodexSkillPath()))
  assert.ok(await pathExists(userCursorSkillPath()))
  assert.ok(!(await pathExists(codexSkillPath())))
  assert.ok(!(await pathExists(cursorRulePath())))
  assert.ok(!(await pathExists(claudeSkillPath())))
})

test('ai-tools ensure --tool auto falls back to Codex, Claude, and Cursor user skills', async () => {
  const payload = expectSuccess(
    runSkills(['ensure', '--tool', 'auto']),
    'ai-tools ensure',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [
      ['codex', 'user', 'installed'],
      ['claude', 'user', 'installed'],
      ['cursor', 'user', 'installed'],
    ],
  )
})

test('ai-tools ensure --tool auto also installs the shared folder when Antigravity is set up', async () => {
  await mkdir(join(workDir, '.claude'))
  await mkdir(join(homeDir, '.gemini', 'config'), { recursive: true })

  const payload = expectSuccess(
    runSkills(['ensure', '--tool', 'auto']),
    'ai-tools ensure',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [
      ['codex', 'user', 'installed'],
      ['claude', 'user', 'installed'],
    ],
  )
  assert.ok(await pathExists(userCodexSkillPath()))
})

test('ai-tools ensure --tool auto ignores a ~/.gemini folder without Antigravity', async () => {
  await mkdir(join(workDir, '.claude'))
  await mkdir(join(homeDir, '.gemini'))

  const payload = expectSuccess(
    runSkills(['ensure', '--tool', 'auto']),
    'ai-tools ensure',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => t.tool),
    ['claude'],
  )
})

test('ai-tools install --tool antigravity writes the folder shared with Codex once', async () => {
  const payload = expectSuccess(
    runSkills(['install', '--tool', 'antigravity,codex']),
    'ai-tools install',
  )
  assert.deepEqual(
    payload.data.targets.map((t: any) => [t.tool, t.scope, t.action]),
    [['codex', 'project', 'installed']],
  )
  assert.ok(await pathExists(codexSkillPath()))
})

test('ai-tools ensure rejects unmanaged or broken files without overwriting', async () => {
  await mkdir(join(workDir, '.claude', 'skills', 'artifactshare'), {
    recursive: true,
  })
  await writeFile(claudeSkillPath(), 'hand-written skill\n')

  const payload = expectFailure(runSkills(['ensure', '--tool', 'claude']), {
    command: 'ai-tools ensure',
    code: 'skill_update_conflict',
  })
  assert.equal(
    payload.error.details.path,
    join('.claude', 'skills', 'artifactshare', 'SKILL.md'),
  )
  assert.equal(
    await readFile(claudeSkillPath(), 'utf8'),
    'hand-written skill\n',
  )
})

test('only ai-tools ensure accepts --tool auto', async () => {
  expectFailure(runSkills(['install', '--tool', 'auto']), {
    command: 'ai-tools install',
    code: 'validation_failed',
  })
  expectFailure(runSkills(['update', '--tool', 'auto']), {
    command: 'ai-tools update',
    code: 'validation_failed',
  })
  expectFailure(runSkills(['remove', '--tool', 'auto']), {
    command: 'ai-tools remove',
    code: 'validation_failed',
  })
  expectFailure(runSkills(['ensure', '--tool', 'auto', '--scope', 'project']), {
    command: 'ai-tools ensure',
    code: 'validation_failed',
  })
  expectSuccess(
    runSkills(['ensure', '--tool', 'auto', '--scope', 'user']),
    'ai-tools ensure',
  )
})

test('ai-tools ensure --tool auto fails on a broken managed user skill', async () => {
  await mkdir(join(workDir, '.claude'))
  expectSuccess(
    runSkills(['install', '--tool', 'claude', '--scope', 'user']),
    'ai-tools install',
  )
  const installed = await readFile(userClaudeSkillPath(), 'utf8')
  const broken = installed.replace(/version: \d+/, 'version: x')
  await writeFile(userClaudeSkillPath(), broken)

  expectFailure(runSkills(['ensure', '--tool', 'auto']), {
    command: 'ai-tools ensure',
    code: 'skill_update_conflict',
  })
  assert.equal(await readFile(userClaudeSkillPath(), 'utf8'), broken)
})

test('ai-tools list reports detection, install state, and update availability', async () => {
  expectSuccess(runSkills(['install', '--tool', 'codex']), 'ai-tools install')
  expectSuccess(
    runSkills(['install', '--tool', 'cursor', '--scope', 'project']),
    'ai-tools install',
  )
  expectSuccess(
    runSkills(['install', '--tool', 'cursor', '--scope', 'user']),
    'ai-tools install',
  )

  const payload = expectSuccess(runSkills(['list']), 'ai-tools list')
  assert.equal(typeof payload.data.bundled_version, 'number')
  assert.equal(payload.data.targets.length, 6)

  const codexProject = payload.data.targets.find(
    (t: any) => t.tool === 'codex' && t.scope === 'project',
  )
  assert.deepEqual(codexProject, {
    aliases: [
      {
        tool: 'codex',
        scope: 'project',
        path: ' .agents/skills/artifactshare/SKILL.md'.trim(),
        folder_path: '.agents/skills/artifactshare',
      },
    ],
    resolved_folder_path: await realpath(dirname(codexSkillPath())),
    tool: 'codex',
    scope: 'project',
    path: join('.agents', 'skills', 'artifactshare', 'SKILL.md'),
    detected: true,
    folder_path: join('.agents', 'skills', 'artifactshare'),
    complete: true,
    current: true,
    older_version: false,
    missing_files: [],
    different_files: [],
    modified_files: [],
    user_links: [],
    ownership_manifest: 'valid',
    installed: true,
    managed: true,
    installed_version: payload.data.bundled_version,
    update_available: false,
  })
  const claudeProject = payload.data.targets.find(
    (t: any) => t.tool === 'claude' && t.scope === 'project',
  )
  assert.equal(claudeProject.detected, false)
  assert.equal(claudeProject.installed, false)
  assert.equal(claudeProject.installed_version, null)
  const cursorUser = payload.data.targets.find(
    (t: any) => t.tool === 'cursor' && t.scope === 'user',
  )
  assert.equal(
    cursorUser.path,
    join(homeDir, '.cursor', 'skills', 'artifactshare', 'SKILL.md'),
  )
  assert.equal(cursorUser.installed, true)
  assert.equal(cursorUser.managed, true)
  const cursorProject = payload.data.targets.find(
    (t: any) => t.tool === 'cursor' && t.scope === 'project',
  )
  assert.equal(
    cursorProject.path,
    join('.cursor', 'skills', 'artifactshare', 'SKILL.md'),
  )
  assert.equal(cursorProject.installed, true)
  assert.equal(cursorProject.managed, true)
})

test('ai-tools update rewrites outdated managed files and skips unmanaged ones', async () => {
  expectSuccess(
    runSkills(['install', '--tool', 'codex', '--tool', 'claude']),
    'ai-tools install',
  )
  const installed = await readFile(codexSkillPath(), 'utf8')
  await writeLegacySkill(
    codexSkillPath(),
    installed.replace(/version: \d+/, 'version: 0'),
  )
  await mkdir(join(workDir, '.cursor', 'skills', 'artifactshare'), {
    recursive: true,
  })
  await writeFile(cursorRulePath(), 'my own rule\n')

  const payload = expectSuccess(runSkills(['update']), 'ai-tools update')
  const actions = Object.fromEntries(
    payload.data.targets.map((t: any) => [`${t.tool}:${t.scope}`, t.action]),
  )
  assert.equal(actions['codex:project'], 'updated')
  assert.equal(actions['claude:project'], 'unchanged')
  assert.equal(actions['cursor:project'], 'skipped_unmanaged')
  assert.equal(actions['codex:user'], 'not_installed')
  assert.equal(await readFile(codexSkillPath(), 'utf8'), installed)
  assert.equal(await readFile(cursorRulePath(), 'utf8'), 'my own rule\n')
})

test('ai-tools update fails on a broken managed marker', async () => {
  expectSuccess(runSkills(['install', '--tool', 'codex']), 'ai-tools install')
  const installed = await readFile(codexSkillPath(), 'utf8')
  await writeFile(
    codexSkillPath(),
    installed.replace(/version: \d+/, 'version: x'),
  )

  expectFailure(runSkills(['update']), {
    command: 'ai-tools update',
    code: 'skill_update_conflict',
  })
})

test('ai-tools remove deletes only managed files and cleans up skill directories', async () => {
  expectSuccess(
    runSkills(['install', '--tool', 'codex', '--tool', 'cursor']),
    'ai-tools install',
  )
  await mkdir(join(workDir, '.claude', 'skills', 'artifactshare'), {
    recursive: true,
  })
  await writeFile(claudeSkillPath(), 'hand-written skill\n')

  const payload = expectSuccess(runSkills(['remove']), 'ai-tools remove')
  const actions = Object.fromEntries(
    payload.data.targets.map((t: any) => [`${t.tool}:${t.scope}`, t.action]),
  )
  assert.equal(actions['codex:project'], 'removed')
  assert.equal(actions['cursor:project'], 'removed')
  assert.equal(actions['claude:project'], 'skipped_unmanaged')
  assert.ok(!(await pathExists(join(workDir, '.agents', 'skills'))))
  assert.ok(await pathExists(join(workDir, '.agents')))
  assert.equal(
    await readFile(claudeSkillPath(), 'utf8'),
    'hand-written skill\n',
  )
})

test('ai-tools remove --dry-run keeps files in place', async () => {
  expectSuccess(runSkills(['install', '--tool', 'codex']), 'ai-tools install')
  const payload = expectSuccess(
    runSkills(['remove', '--tool', 'codex', '--dry-run']),
    'ai-tools remove',
  )
  assert.equal(payload.data.dry_run, true)
  assert.equal(payload.data.targets[0].action, 'removed')
  assert.ok(await pathExists(codexSkillPath()))
})

test('ai-tools update and remove handle cursor user scope targets', async () => {
  expectSuccess(
    runSkills(['install', '--tool', 'cursor', '--scope', 'user']),
    'ai-tools install',
  )
  const installed = await readFile(userCursorSkillPath(), 'utf8')
  await writeLegacySkill(
    userCursorSkillPath(),
    installed.replace(/version: \d+/, 'version: 0'),
  )

  const updated = expectSuccess(
    runSkills(['update', '--tool', 'cursor', '--scope', 'user']),
    'ai-tools update',
  )
  assert.equal(updated.data.targets[0].action, 'updated')
  assert.equal(await readFile(userCursorSkillPath(), 'utf8'), installed)

  const removed = expectSuccess(
    runSkills(['remove', '--tool', 'cursor', '--scope', 'user']),
    'ai-tools remove',
  )
  assert.equal(removed.data.targets[0].action, 'removed')
  assert.ok(!(await pathExists(userCursorSkillPath())))
  assert.ok(
    !(await pathExists(join(homeDir, '.cursor', 'skills', 'artifactshare'))),
  )
  assert.ok(!(await pathExists(join(homeDir, '.cursor', 'skills'))))
  assert.ok(await pathExists(join(homeDir, '.cursor')))
})

test('ai-tools ensure rejects unmanaged or broken cursor user skills', async () => {
  await mkdir(join(homeDir, '.cursor', 'skills', 'artifactshare'), {
    recursive: true,
  })
  await writeFile(userCursorSkillPath(), 'hand-written skill\n')

  const unmanaged = expectFailure(
    runSkills(['ensure', '--tool', 'cursor', '--scope', 'user']),
    { command: 'ai-tools ensure', code: 'skill_update_conflict' },
  )
  assert.equal(
    unmanaged.error.details.path,
    join(homeDir, '.cursor', 'skills', 'artifactshare', 'SKILL.md'),
  )

  expectSuccess(
    runSkills(['install', '--tool', 'cursor', '--scope', 'user', '--force']),
    'ai-tools install',
  )
  const installed = await readFile(userCursorSkillPath(), 'utf8')
  const broken = installed.replace(/version: \d+/, 'version: x')
  await writeFile(userCursorSkillPath(), broken)

  expectFailure(runSkills(['ensure', '--tool', 'cursor', '--scope', 'user']), {
    command: 'ai-tools ensure',
    code: 'skill_update_conflict',
  })
  assert.equal(await readFile(userCursorSkillPath(), 'utf8'), broken)
})

test('ai-tools without a subcommand fails with guidance', async () => {
  expectFailure(runSkills([]), {
    command: 'ai-tools',
    code: 'validation_failed',
  })
})

for (const value of [
  undefined,
  'absolute',
  'relative',
  '~/.claude',
  ' spaced ',
]) {
  test(`Claude user target resolves ${JSON.stringify(value)} across actions and status`, async () => {
    const root =
      value === undefined
        ? join(homeDir, '.claude')
        : value === 'absolute'
          ? join(homeDir, 'custom-claude')
          : join(workDir, value)
    const env = {
      ...isolation(),
      ...(value === undefined
        ? {}
        : { CLAUDE_CONFIG_DIR: value === 'absolute' ? root : value }),
    }
    const invoke = (args: string[]) =>
      run(['ai-tools', ...args, '--json'], env, { cwd: workDir })
    const args = ['--tool', 'claude', '--scope', 'user']
    const path = join(root, 'skills', 'artifactshare', 'SKILL.md')
    const content = await bundled('SKILL.md')
    const dry = expectSuccess(invoke(['install', ...args, '--dry-run']))
    assert.equal(dry.data.targets[0].path, path)
    assert.equal(await pathExists(path), false)
    expectSuccess(invoke(['install', ...args]))
    assert.equal(await readFile(path, 'utf8'), content)
    if (value !== undefined)
      assert.equal(await pathExists(userClaudeSkillPath()), false)
    const listed = expectSuccess(invoke(['list'])).data.targets.find(
      (t: any) => t.tool === 'claude' && t.scope === 'user',
    )
    assert.equal(listed.path, path)
    assert.equal(listed.detected, true)
    assert.equal(listed.installed, true)
    const diagnostic = expectSuccess(
      run(
        ['doctor', '--json'],
        { ...env, ARTIFACTSHARE_TOKEN: '' },
        { cwd: workDir },
      ),
    ).data.skills.targets.find(
      (t: any) => t.tool === 'claude' && t.scope === 'user',
    )
    assert.equal(diagnostic.path, path)
    assert.equal(diagnostic.installed, true)
    assert.equal(diagnostic.installed_version, listed.installed_version)

    for (const action of ['update', 'ensure']) {
      await writeLegacySkill(
        path,
        content.replace(/version: \d+/, 'version: 0'),
      )
      const result = expectSuccess(invoke([action, ...args]))
      assert.equal(result.data.targets[0].path, path)
      assert.equal(result.data.targets[0].action, 'updated')
      assert.equal(await readFile(path, 'utf8'), content)
    }
    expectSuccess(invoke(['remove', ...args, '--dry-run']))
    assert.equal(await readFile(path, 'utf8'), content)
    const removed = expectSuccess(invoke(['remove', ...args]))
    assert.equal(removed.data.targets[0].path, path)
    assert.equal(await pathExists(join(root, 'skills')), false)
    assert.equal(await pathExists(root), true)
  })
}

for (const value of ['', ' \t ']) {
  test(`blank Claude root ${JSON.stringify(value)} is diagnostic only`, async () => {
    const env = { ...isolation(), CLAUDE_CONFIG_DIR: value }
    const invoke = (args: string[]) =>
      run(['ai-tools', ...args, '--json'], env, { cwd: workDir })
    for (const action of ['install', 'ensure', 'update', 'remove']) {
      const failure = expectFailure(
        invoke([action, '--tool', 'codex,claude', '--scope', 'user']),
        { code: 'validation_failed' },
      )
      assert.match(failure.error.hint, /CLAUDE_CONFIG_DIR/)
      assert.equal(await pathExists(userCodexSkillPath()), false)
    }
    const automatic = expectSuccess(invoke(['ensure', '--tool', 'auto']))
    assert.deepEqual(
      automatic.data.targets.map((t: any) => t.tool),
      ['codex', 'cursor'],
    )
    const target = expectSuccess(invoke(['list'])).data.targets.find(
      (t: any) => t.tool === 'claude' && t.scope === 'user',
    )
    assert.match(target.hint, /CLAUDE_CONFIG_DIR/)
    assert.deepEqual(target, {
      aliases: [
        { tool: 'claude', scope: 'user', path: null, folder_path: null },
      ],
      resolved_folder_path: null,
      tool: 'claude',
      scope: 'user',
      path: null,
      available: false,
      code: 'validation_failed',
      hint: target.hint,
      installed: false,
      managed: false,
      installed_version: null,
      update_available: false,
      detected: false,
      folder_path: null,
      complete: false,
      current: false,
      older_version: false,
      missing_files: [],
      different_files: [],
      modified_files: [],
      ownership_manifest: 'absent',
    })
    for (const action of ['update', 'remove']) {
      for (const scopeArgs of [[], ['--scope', 'user']]) {
        const result = expectSuccess(invoke([action, ...scopeArgs]))
        const diagnostic = result.data.targets.find(
          (t: any) => t.tool === 'claude' && t.scope === 'user',
        )
        assert.deepEqual(diagnostic, {
          aliases: [
            { tool: 'claude', scope: 'user', path: null, folder_path: null },
          ],
          resolved_folder_path: null,
          tool: 'claude',
          scope: 'user',
          path: null,
          folder_path: null,
          action: 'skipped',
          code: target.code,
          hint: target.hint,
        })
        assert.ok(result.data.targets.some((t: any) => t.tool === 'codex'))
        assert.ok(result.data.targets.some((t: any) => t.tool === 'cursor'))
        if (scopeArgs.length > 0) {
          assert.ok(result.data.targets.every((t: any) => t.scope === 'user'))
        }
      }
    }
    expectSuccess(invoke(['install', '--tool', 'claude', '--scope', 'project']))
    assert.equal(
      await readFile(claudeSkillPath(), 'utf8'),
      await bundled('SKILL.md'),
    )
    assert.equal(await pathExists(userClaudeSkillPath()), false)
    assert.equal(await pathExists(join(workDir, 'skills')), false)
  })
}

test('custom Claude root leaves legacy files and other tool paths unchanged', async () => {
  expectSuccess(runSkills(['install', '--tool', 'claude', '--scope', 'user']))
  const legacy = (await bundled('SKILL.md')).replace(
    /version: \d+/,
    'version: 0',
  )
  await writeFile(userClaudeSkillPath(), legacy)
  const root = join(homeDir, 'custom')
  const env = {
    ...isolation(),
    CLAUDE_CONFIG_DIR: root,
    CODEX_HOME: root,
    CURSOR_CONFIG_DIR: root,
  }
  for (const scope of ['user', 'project']) {
    expectSuccess(
      run(
        [
          'ai-tools',
          'install',
          '--tool',
          'codex,claude,cursor',
          '--scope',
          scope,
          '--json',
        ],
        env,
        { cwd: workDir },
      ),
    )
  }
  for (const path of [
    userCodexSkillPath(),
    userCursorSkillPath(),
    codexSkillPath(),
    claudeSkillPath(),
  ]) {
    assert.equal(await readFile(path, 'utf8'), await bundled('SKILL.md'))
  }
  assert.equal(
    await readFile(cursorRulePath(), 'utf8'),
    await bundled('SKILL.md'),
  )
  expectSuccess(
    run(
      ['ai-tools', 'remove', '--tool', 'claude', '--scope', 'user', '--json'],
      env,
      { cwd: workDir },
    ),
  )
  assert.equal(await readFile(userClaudeSkillPath(), 'utf8'), legacy)
})

test('existing custom Claude root preserves all-tool fallback in an empty project', async () => {
  const root = join(homeDir, 'custom-claude')
  await mkdir(root)
  const result = expectSuccess(
    run(
      ['ai-tools', 'ensure', '--tool', 'auto', '--json'],
      {
        ...isolation(),
        CLAUDE_CONFIG_DIR: root,
      },
      { cwd: workDir },
    ),
  )
  const paths = [
    userCodexSkillPath(),
    join(root, 'skills', 'artifactshare', 'SKILL.md'),
    userCursorSkillPath(),
  ]
  assert.deepEqual(
    result.data.targets.map((t: any) => t.path),
    paths,
  )
  for (const path of paths) {
    assert.equal(await readFile(path, 'utf8'), await bundled('SKILL.md'))
  }
  assert.equal(await pathExists(userClaudeSkillPath()), false)
})

for (const value of ['', ' \t ']) {
  for (const action of ['update', 'remove']) {
    test(`Claude ${action} without scope processes project with blank root ${JSON.stringify(value)}`, async () => {
      const env = { ...isolation(), CLAUDE_CONFIG_DIR: value }
      const invoke = (args: string[]) =>
        run(['ai-tools', ...args, '--json'], env, { cwd: workDir })
      expectSuccess(
        invoke(['install', '--tool', 'claude', '--scope', 'project']),
      )
      const content = await bundled('SKILL.md')
      await writeLegacySkill(
        claudeSkillPath(),
        content.replace(/version: \d+/, 'version: 0'),
      )
      const diagnostic = expectSuccess(invoke(['list'])).data.targets.find(
        (t: any) => t.tool === 'claude' && t.scope === 'user',
      )
      const result = expectSuccess(invoke([action, '--tool', 'claude']))
      assert.equal(result.data.targets.length, 2)
      assert.equal(
        result.data.targets[0].action,
        action === 'update' ? 'updated' : 'removed',
      )
      assert.deepEqual(result.data.targets[1], {
        aliases: [
          { tool: 'claude', scope: 'user', path: null, folder_path: null },
        ],
        resolved_folder_path: null,
        tool: 'claude',
        scope: 'user',
        path: null,
        folder_path: null,
        action: 'skipped',
        code: diagnostic.code,
        hint: diagnostic.hint,
      })
      if (action === 'update') {
        assert.equal(await readFile(claudeSkillPath(), 'utf8'), content)
      } else {
        assert.equal(await pathExists(claudeSkillPath()), false)
      }
      assert.equal(await pathExists(userClaudeSkillPath()), false)
      assert.equal(await pathExists(join(workDir, 'skills')), false)
    })
  }
}

async function writeLegacySkill(path: string, content: string) {
  await rm(join(dirname(path), 'references'), { recursive: true, force: true })
  await rm(join(dirname(path), '.artifactshare-managed.json'), { force: true })
  await writeFile(path, content)
}
