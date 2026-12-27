import { CLI_INVOCATION, SCHEMA_VERSION } from './constants.js'
import type {
  OpenData,
  CliError,
  CliOptions,
  OutputMode,
  SkillAutoUpdateData,
} from './types.js'
import {
  ArtifactGetResponseSchema,
  ArtifactVersionsResponseSchema,
  type ArtifactGetResponse,
  type ArtifactVersionsResponse,
  ArtifactDeleteResponseSchema,
  ArtifactReadResponseSchema,
  ArtifactsListResponseSchema,
  DownloadManifestResponseSchema,
  ResolveResponseSchema,
  SkillDefaultChainResponseSchema,
  SkillListResponseSchema,
  SkillMaintainerChangeResponseSchema,
  SkillMaintainersResponseSchema,
  SkillCopyResponseSchema,
  SkillRestoreResponseSchema,
  SkillShowResponseSchema,
  SkillTransferResponseSchema,
  type ArtifactDeleteResponse,
  type ArtifactReadResponse,
  type ArtifactsListResponse,
  type DownloadManifestResponse,
  type ResolveResponse,
  type SkillAudience,
  type SkillDefaultChain,
  type SkillDefaultPlace,
  type SkillMaintainersResponse,
  type SkillPerson,
} from '@artifactshare/contract'
import { serviceError } from './errors.js'
import { isContract, isRecord } from './validators.js'

export function outputModeFromArgv(argv: string[]): OutputMode {
  return outputMode({ json: argv.includes('--json') })
}

export function outputMode(options: CliOptions): OutputMode {
  return {
    json:
      Boolean(options.json) ||
      process.env.CI === 'true' ||
      !process.stdout.isTTY,
  }
}

type Success = { command: string; data: unknown; mode: OutputMode }
type Deferred = { success: Success } | { text: string }

let deferred: Deferred[] | null = null

export function writeSuccess(
  command: string,
  data: unknown,
  mode: OutputMode,
): void {
  if (!mode.json && command === 'share' && !shareSuccessFields(data)) {
    return writeFailure(
      command,
      serviceError(
        'Share succeeded but the response did not include an artifact id and URL.',
      ),
      mode,
    )
  }
  if (deferred) deferred.push({ success: { command, data, mode } })
  else emitSuccess({ command, data, mode })
}

export async function deferOutput(
  mode: OutputMode,
  run: () => Promise<void>,
): Promise<(autoUpdate?: SkillAutoUpdateData) => void> {
  const previous = deferred
  const collected: Deferred[] = []
  deferred = collected
  const flush = (autoUpdate?: SkillAutoUpdateData) => {
    const last = collected.findLastIndex((entry) => 'success' in entry)
    collected.forEach((entry, index) => {
      if ('text' in entry) process.stdout.write(entry.text)
      else emitSuccess(entry.success, index === last ? autoUpdate : undefined)
    })
    if (autoUpdate && !mode.json)
      process.stdout.write(
        skillAutoUpdateHumanOutput({ skills: { auto_update: autoUpdate } }),
      )
  }
  try {
    await run()
  } catch (error) {
    deferred = previous
    flush()
    throw error
  }
  deferred = previous
  return flush
}

function emitSuccess(
  { command, data, mode }: Success,
  autoUpdate?: SkillAutoUpdateData,
): void {
  if (mode.json) {
    const payload = {
      schema_version: SCHEMA_VERSION,
      ok: true,
      command,
      data: dataWithSkillAutoUpdate(data, autoUpdate),
    }
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    for (const warning of skillWarnings(data, autoUpdate))
      process.stderr.write(
        `${JSON.stringify({ schema_version: SCHEMA_VERSION, warning })}\n`,
      )
    return
  }
  process.stdout.write(humanSuccess(command, data))
  const check = skillCheckNotice(data)
  if (check) process.stderr.write(`Skill check: ${check.message}\n`)
  const images = missingImagesNotice(data)
  if (images) process.stderr.write(`Warning: ${images}\n`)
}

function skillWarnings(
  data: unknown,
  autoUpdate: SkillAutoUpdateData | undefined,
): Array<{ code: string; message: string }> {
  const check = skillCheckNotice(data)
  const stale = (autoUpdate?.targets ?? []).filter(
    (target) => target.action === 'update_recommended',
  )
  const images = missingImagesNotice(data)
  return [
    ...(images ? [{ code: 'images_missing', message: images }] : []),
    ...(check
      ? [{ code: `skill_check_${check.status}`, message: check.message }]
      : []),
    ...stale.map((target) => ({
      code: 'skill_update_recommended',
      message: `The Artifact Share agent skill at ${target.path} is ${target.installed_version === null ? 'not the bundled version' : `v${target.installed_version}`}; this CLI bundles v${target.bundled_version}, which may add steps such as \`skill get\` before writing. ${target.update_command ? `Run \`${target.update_command}\`` : 'Update it'}, then read it again.${target.hint ? ` ${target.hint}` : ''}`,
    })),
  ]
}

function missingImagesNotice(data: unknown): string | null {
  if (!isRecord(data) || !isRecord(data.images)) return null
  const { missing } = data.images
  if (!Array.isArray(missing) || missing.length === 0) return null
  const list = missing
    .filter(isRecord)
    .map(({ path, reason }) => `${String(path)} (${String(reason)})`)
  return `The Markdown refers to images that Artifact Share does not have: ${list.join(', ')}. Put each file at that path beside the Markdown, then run update.`
}

const SKILL_CHECK_NOTICES = new Set([
  'different_skill',
  'older_version',
  'not_read',
])

function skillCheckNotice(
  data: unknown,
): { status: string; message: string } | null {
  if (!isRecord(data) || !isRecord(data.skill_check)) return null
  const { status, message } = data.skill_check
  return typeof status === 'string' &&
    SKILL_CHECK_NOTICES.has(status) &&
    typeof message === 'string'
    ? { status, message }
    : null
}

export function writeSuccessLine(
  command: string,
  data: unknown,
  mode: OutputMode,
): void {
  const payload = { schema_version: SCHEMA_VERSION, ok: true, command, data }
  if (mode.json) {
    process.stdout.write(`${JSON.stringify(payload)}\n`)
    return
  }
  process.stdout.write(`${JSON.stringify(data)}\n`)
}

function dataWithSkillAutoUpdate<T>(
  data: T,
  autoUpdate: SkillAutoUpdateData | undefined,
): T {
  if (!autoUpdate || autoUpdate.targets.length === 0) return data
  if (!isRecord(data)) return data
  const existingSkills = isRecord(data.skills) ? data.skills : {}
  return {
    ...data,
    skills: {
      ...existingSkills,
      auto_update: autoUpdate,
    },
  }
}

export function writeFailure(
  command: string,
  error: CliError,
  mode: OutputMode,
): void {
  const payload = { schema_version: SCHEMA_VERSION, ok: false, command, error }
  if (mode.json) {
    process.stderr.write(`${JSON.stringify(payload, null, 2)}\n`)
  } else {
    const upgradeRequest = isRecord(error.details?.upgrade_request)
      ? error.details.upgrade_request
      : null
    const upgradeHint =
      upgradeRequest?.kind === 'contact' &&
      typeof upgradeRequest.request_message === 'string'
        ? upgradeRequest.request_message
        : upgradeRequest?.kind === 'billing' &&
            typeof upgradeRequest.upgrade_url === 'string'
          ? upgradeRequest.upgrade_url
          : upgradeRequest?.kind === 'support' &&
              typeof upgradeRequest.support_url === 'string'
            ? upgradeRequest.support_url
            : null
    process.stderr.write(
      `Error: ${error.message}\nWhy: ${error.why}\nHint: ${error.hint}${upgradeHint ? `\n${upgradeHint}` : ''}\n`,
    )
  }
  process.exitCode = 1
}

export function writeText(text: string): void {
  if (deferred) deferred.push({ text })
  else process.stdout.write(text)
}

export function writeEvent(data: unknown): void {
  process.stderr.write(`${JSON.stringify(data)}\n`)
}

const HUMAN_RENDERERS: Record<string, (data: unknown) => string> = {
  share: shareHumanOutput,
  download: downloadHumanOutput,
  doctor: doctorHumanOutput,
  open: openHumanOutput,
  init: initHumanOutput,
  'artifacts list': artifactsListHumanOutput,
  changelog: changelogHumanOutput,
  login: credentialLifetimeHumanOutput,
  whoami: credentialLifetimeHumanOutput,
  'skill list': skillListHumanOutput,
  'skill show': skillShowHumanOutput,
  'skill default': skillDefaultHumanOutput,
  'skill maintainers': skillMaintainersHumanOutput,
  'skill transfer': skillTransferHumanOutput,
  'skill restore': skillRestoreHumanOutput,
  'skill copy': skillCopyHumanOutput,
  'skill init': skillInitHumanOutput,
}

function humanSuccess(command: string, data: unknown): string {
  return (HUMAN_RENDERERS[command] ?? jsonHumanOutput)(data)
}

function jsonHumanOutput(data: unknown): string {
  return `${JSON.stringify(data, null, 2)}\n`
}

function shareHumanOutput(data: unknown): string {
  const fields = shareSuccessFields(data)
  if (!fields) return jsonHumanOutput(data)
  const output = [
    'Shared',
    `Artifact ID: ${fields.artifactId}`,
    `URL: ${fields.url}`,
    `Destination: ${fields.destinationType}${fields.projectId ? ` (${fields.projectId})` : ''}`,
    `Visibility: ${fields.visibility}`,
    ...(fields.visibilityHint ? [`Note: ${fields.visibilityHint}`] : []),
    '',
  ].join('\n')
  const warnings = shareWarnings(data)
  return warnings.length
    ? `${output}${warnings.map((message) => `Warning: ${message}`).join('\n')}\n`
    : output
}

function downloadHumanOutput(data: unknown): string {
  if (!isRecord(data) || !Array.isArray(data.backup_paths))
    return jsonHumanOutput(data)
  const recovery = data.backup_paths
    .map(
      (path) =>
        `Original data retained at ${String(path)}; inspect it before manual cleanup.`,
    )
    .join('\n')
  return `${jsonHumanOutput(data)}${recovery ? `${recovery}\n` : ''}`
}

function artifactsListHumanOutput(data: unknown): string {
  if (
    !isRecord(data) ||
    data.has_more !== true ||
    typeof data.next_cursor !== 'string'
  )
    return jsonHumanOutput(data)
  return `${jsonHumanOutput(data)}Repeat the original command with all query and filter options, adding or replacing --cursor ${data.next_cursor}\n`
}

function credentialLifetimeHumanOutput(data: unknown): string {
  const body = `${JSON.stringify(data, null, 2)}`
  if (!isRecord(data) || !isRecord(data.renewal)) return `${body}\n`
  const lines = [body]
  if ('session_expires_at' in data) {
    lines.push(
      `Session expires: ${typeof data.session_expires_at === 'string' ? data.session_expires_at : 'unknown'}`,
    )
  }
  if ('refresh_credential_expires_at' in data) {
    lines.push(
      `Refresh credential expires: ${typeof data.refresh_credential_expires_at === 'string' ? data.refresh_credential_expires_at : 'unknown'}`,
    )
  }
  if (data.renewal.kind === 'automatic') {
    lines.push(
      'Renewal: normal CLI use automatically renews an unauthorized session while the refresh credential remains valid.',
    )
  }
  return `${lines.join('\n')}\n`
}

function audienceText(audience: SkillAudience): string {
  switch (audience.kind) {
    case 'workspace':
      return 'Everyone in the workspace'
    case 'project':
      return audience.project
        ? `Members of "${audience.project.name}"`
        : 'Members of a project'
    case 'people':
      return 'Specific people'
    case 'only_owner':
      return audience.mine ? 'Only me' : 'Only the person who published it'
  }
}

function defaultText(place: SkillDefaultPlace): string {
  switch (place.kind) {
    case 'workspace':
      return 'Workspace default'
    case 'user':
      return 'Your default'
    case 'project':
      return `Default of "${place.project.name}"`
  }
}

function defaultsText(places: SkillDefaultPlace[]): string {
  return places.length === 0 ? 'None' : places.map(defaultText).join(', ')
}

function fallbackLine(chain: SkillDefaultChain): string {
  const skill = chain.effective === null ? null : chain[chain.effective]
  if (!skill)
    return 'If the project you post to has no default, your AI uses no skill.'
  const which =
    chain.effective === 'user' ? 'your default' : "the workspace's default"
  return `If the project you post to has no default, your AI uses "${skill.title}" (${which}).`
}

function columns(rows: string[][]): string {
  const widths = rows[0]!.map((_, index) =>
    Math.max(...rows.map((row) => row[index]!.length)),
  )
  return rows
    .map((row) =>
      row
        .map((cell, index) =>
          index === row.length - 1 ? cell : cell.padEnd(widths[index]!),
        )
        .join('  ')
        .trimEnd(),
    )
    .join('\n')
}

function skillListHumanOutput(data: unknown): string {
  if (!isContract(SkillListResponseSchema, data)) return jsonHumanOutput(data)
  const table =
    data.skills.length === 0
      ? 'No skills yet. Publish one with skill publish <folder>.'
      : columns([
          ['Skill', 'Who can use it', 'Default', 'Made', 'ID'],
          ...data.skills.map((skill) => [
            `${skill.title}${skill.has_scripts ? ' (scripts)' : ''}`,
            audienceText(skill.audience),
            defaultsText(skill.defaults),
            String(skill.made_count),
            skill.id,
          ]),
        ])
  return `${table}\n\n${fallbackLine(data.default_chain)}\n`
}

const CHAIN_LEVELS = [
  ['project', 'Project default'],
  ['user', 'Your default'],
  ['workspace', 'Workspace default'],
] as const

function personText(person: SkillPerson): string {
  const name = person.name?.trim()
  const who = name ? `${name} <${person.email}>` : person.email
  return person.kind === 'bot' ? `${who} (bot)` : who
}

function maintainersText(data: SkillMaintainersResponse): string {
  const lines = [
    `Who can update "${data.skill.name}"`,
    `  Owner: ${personText(data.owner)}`,
    data.maintainers.length === 0
      ? '  Maintainers: none'
      : `  Maintainers:\n${data.maintainers.map((person) => `    ${personText(person)} (${person.id})`).join('\n')}`,
    '  Workspace admins can also update it.',
  ]
  if (!data.can_manage)
    lines.push(
      '',
      "Only the skill's owner and workspace admins can add or remove maintainers.",
    )
  return `${lines.join('\n')}\n`
}

function skillMaintainersHumanOutput(data: unknown): string {
  const action = isRecord(data) && data.action === 'remove' ? 'remove' : 'add'
  if (isContract(SkillMaintainerChangeResponseSchema, data)) {
    const who = data.person ? personText(data.person) : 'That person'
    const head =
      action === 'add'
        ? data.changed
          ? `Added ${who} as a maintainer.`
          : data.person?.id === data.owner.id
            ? `${who} owns the skill; nothing changed.`
            : `${who} is already a maintainer; nothing changed.`
        : data.changed
          ? `Removed ${who} as a maintainer.`
          : `${who} is not a maintainer; nothing changed.`
    return `${head}\n\n${maintainersText(data)}`
  }
  if (isContract(SkillMaintainersResponseSchema, data))
    return maintainersText(data)
  return jsonHumanOutput(data)
}

function skillTransferHumanOutput(data: unknown): string {
  if (!isContract(SkillTransferResponseSchema, data))
    return jsonHumanOutput(data)
  const owner = personText(data.owner)
  if (!data.changed)
    return `${owner} already owns the skill; nothing changed.\n\n${maintainersText(data)}`
  const previous = personText(data.previous_owner)
  const kept = data.kept_previous
    ? `${previous} stays as a maintainer.`
    : `${previous} is no longer a maintainer.`
  return `${owner} now owns "${data.skill.name}". ${kept}\nIts defaults, versions, sharing, and GitHub following stay as they were.\n\n${maintainersText(data)}`
}

function skillRestoreHumanOutput(data: unknown): string {
  if (!isContract(SkillRestoreResponseSchema, data))
    return jsonHumanOutput(data)
  const from = `v${data.restored_from}`
  const now = `v${data.version_number}`
  if (!data.changed)
    return `"${data.name}" already has the files of ${from} as ${now}; nothing changed.\n${data.url}\n`
  const lines = [
    `Restored ${from} of "${data.name}" as ${now}.`,
    `Every AI that uses the skill reads ${now} from its next request.`,
    data.url,
  ]
  if (data.stopped_following && data.source) {
    const ref = data.source.ref ? `@${data.source.ref}` : ''
    lines.push(
      '',
      `It no longer follows GitHub, so the next commit does not replace ${now}.`,
      'To follow new commits again, choose "Follow new commits" on the skill page, or run:',
      `  ${CLI_INVOCATION} skill publish github:${data.source.repository}/${data.source.path}${ref} --to ${data.id} --follow`,
    )
  }
  return `${lines.join('\n')}\n`
}

function skillCopyHumanOutput(data: unknown): string {
  if (!isContract(SkillCopyResponseSchema, data)) return jsonHumanOutput(data)
  const from = `"${data.copied_from.name}" v${data.copied_from.version_number}`
  const where =
    data.visibility === 'private'
      ? 'Only you can open it.'
      : 'Members of its project can open it.'
  const lead = data.created
    ? `Made your own copy of ${from}. ${where}`
    : `You already copied ${from}. ${where}`
  return [
    lead,
    'Later versions of the original do not reach the copy.',
    data.url,
    '',
    'To change it, publish a folder to it; to have your AI use it, make it your default:',
    `  ${CLI_INVOCATION} skill publish <folder> --to ${data.id}`,
    `  ${CLI_INVOCATION} skill default set ${data.id}`,
    '',
  ].join('\n')
}

function skillDefaultHumanOutput(data: unknown): string {
  if (!isContract(SkillDefaultChainResponseSchema, data))
    return jsonHumanOutput(data)
  const where = data.destination
    ? `When you post to "${data.destination.name}"`
    : 'When you post outside a project'
  const used = data.effective === null ? null : data[data.effective]
  const levels = CHAIN_LEVELS.filter(
    ([level]) => level !== 'project' || data.destination,
  )
  const rows = levels.map(([level, label], index) => {
    const skill = data[level]
    const status =
      level === data.effective
        ? 'used'
        : skill === null
          ? 'not set'
          : 'not used: an earlier default applies'
    return [
      `${index + 1}. ${label}`,
      skill ? `${skill.title} (${skill.id})` : 'None',
      status,
    ]
  })
  return [
    used
      ? `${where}, your AI reads "${used.title}".`
      : `${where}, your AI uses no skill.`,
    '',
    columns(rows),
    '',
    'To use another skill once, name it in your instruction.',
    '',
  ].join('\n')
}

function skillInitHumanOutput(data: unknown): string {
  if (
    !isRecord(data) ||
    typeof data.path !== 'string' ||
    typeof data.next_command !== 'string' ||
    !Array.isArray(data.files)
  )
    return jsonHumanOutput(data)
  return [
    `Created ${data.path}`,
    ...data.files.map((file) => `  ${String(file)}`),
    '',
    'Fill in SKILL.md and references/, then publish the folder:',
    `  ${data.next_command}`,
    '',
  ].join('\n')
}

function skillShowHumanOutput(data: unknown): string {
  if (!isContract(SkillShowResponseSchema, data)) return jsonHumanOutput(data)
  const { skill } = data
  const lines = [
    `${skill.title}${skill.title === skill.name ? '' : ` (${skill.name})`} · v${skill.version}${skill.has_scripts ? ' · has scripts' : ''}`,
    skill.description,
    skill.url,
    '',
    `Who can use it: ${audienceText(skill.audience)}`,
    `Default: ${defaultsText(skill.defaults)}`,
    '',
    'Tell your AI:',
    ...data.asks.map((ask) => `  "${ask.prompt}"\n    ${ask.when}`),
    '',
    `Files made with this skill that you can open: ${skill.made_count}`,
    ...data.made.map(
      (made) =>
        `  ${made.title} (v${made.skill_version}${made.made_by ? `, ${made.made_by}` : ''}, ${made.made_at.slice(0, 10)}) ${made.url}`,
    ),
    '',
    fallbackLine(data.default_chain),
  ]
  return `${lines.join('\n')}\n`
}

function shareWarnings(data: unknown): string[] {
  if (!isRecord(data) || !Array.isArray(data.warnings)) return []
  return data.warnings.flatMap((warning) =>
    isRecord(warning) &&
    warning.code === 'slack_reauthorization_required' &&
    typeof warning.message === 'string'
      ? [warning.message]
      : [],
  )
}

export function skillAutoUpdateHumanOutput(data: unknown): string {
  if (!isRecord(data)) return ''
  const skills = data.skills
  if (!isRecord(skills)) return ''
  const autoUpdate = skills.auto_update
  if (!isRecord(autoUpdate) || !Array.isArray(autoUpdate.targets)) return ''
  const lines = autoUpdate.targets.filter(isRecord).map((target) => {
    const label = Array.isArray(target.aliases)
      ? target.aliases
          .filter(isRecord)
          .map((alias) => `${alias.tool}:${alias.scope}`)
          .join(', ')
      : typeof target.tool === 'string' && typeof target.scope === 'string'
        ? `${target.tool}:${target.scope}`
        : 'unknown'
    if (target.action === 'update_recommended') {
      const advice = [target.update_command, target.hint]
        .filter((value) => typeof value === 'string')
        .join('; ')
      return `Skill update recommended: ${label}${advice ? ` (${advice})` : ''}`
    }
    return `Skill updated: ${label}`
  })
  return lines.length > 0 ? `${lines.join('\n')}\n` : ''
}

function initHumanOutput(data: unknown): string {
  const body = `${JSON.stringify(data, null, 2)}`
  const nextCommand = initNextCommand(data)
  if (!nextCommand) return `${body}\n`
  return `${body}\nNext command: ${nextCommand}\n`
}

function initNextCommand(data: unknown): string | null {
  if (!isRecord(data) || data.mode !== 'onboarding') return null
  const steps = data.next_steps
  if (!Array.isArray(steps)) return null
  const pending = steps.find(
    (step) =>
      isRecord(step) && step.done !== true && typeof step.command === 'string',
  )
  return isRecord(pending) && typeof pending.command === 'string'
    ? pending.command
    : null
}

function openHumanOutput(data: unknown): string {
  const body = `${JSON.stringify(data, null, 2)}`
  const nextCommand = openNextCommand(data)
  if (!nextCommand) return `${body}\n`
  return `${body}\nNext command: ${nextCommand}\n`
}

function openNextCommand(data: unknown): string | null {
  if (!isOpenData(data)) return null
  return data.open.kind === 'download_required' ? data.open.next_command : null
}

function isOpenData(data: unknown): data is OpenData {
  if (!isRecord(data)) return false
  const open = data.open
  if (!isRecord(open)) return false
  if (open.kind === 'read') return true
  return (
    open.kind === 'download_required' && typeof open.next_command === 'string'
  )
}

function doctorHumanOutput(data: unknown): string {
  const nextCommand = doctorNextCommand(data)
  const body = `${JSON.stringify(data, null, 2)}`
  if (!nextCommand) return `${body}\n`
  return `${body}\n${nextCommand}\n`
}

function doctorNextCommand(data: unknown): string | null {
  if (!isRecord(data) || !('next_command' in data)) return null
  return typeof data.next_command === 'string' ? data.next_command : null
}

function changelogHumanOutput(data: unknown): string {
  if (!isRecord(data)) return `${JSON.stringify(data, null, 2)}\n`
  const version = typeof data.version === 'string' ? data.version : ''
  const updatesUrl =
    typeof data.updates_url === 'string' ? data.updates_url : ''
  const lines = [`Artifact Share CLI ${version}`, '', `Updates: ${updatesUrl}`]
  const latest = data.latest
  if (isRecord(latest) && typeof latest.body === 'string' && latest.body) {
    const latestVersion =
      typeof latest.version === 'string' ? latest.version : version
    const latestDate = typeof latest.date === 'string' ? latest.date : ''
    lines.push('', `Changes in ${latestVersion} (${latestDate}):`, latest.body)
  }
  return `${lines.join('\n')}\n`
}

function shareSuccessFields(data: unknown): {
  artifactId: string
  url: string
  destinationType: string
  projectId: string | null
  visibility: string
  visibilityHint: string | null
} | null {
  if (!isRecord(data)) return null
  const artifact = data.artifact
  const destination = data.destination
  const share = data.share
  if (!isRecord(artifact) || !isRecord(destination) || !isRecord(share)) {
    return null
  }
  if (
    typeof artifact.id !== 'string' ||
    typeof artifact.url !== 'string' ||
    typeof destination.type !== 'string' ||
    typeof share.visibility !== 'string'
  ) {
    return null
  }
  return {
    artifactId: artifact.id,
    url: artifact.url,
    destinationType: destination.type,
    visibilityHint:
      typeof share.visibility_hint === 'string' ? share.visibility_hint : null,
    projectId:
      typeof destination.project_id === 'string'
        ? destination.project_id
        : null,
    visibility: share.visibility,
  }
}

export function updateSuccessFields(data: unknown): {
  artifactId: string
  url: string
  versionId: string
} | null {
  if (!isRecord(data)) return null
  const artifact = data.artifact
  const version = data.version
  if (!isRecord(artifact) || !isRecord(version)) return null
  if (
    typeof artifact.id !== 'string' ||
    typeof artifact.url !== 'string' ||
    typeof version.id !== 'string'
  ) {
    return null
  }
  return {
    artifactId: artifact.id,
    url: artifact.url,
    versionId: version.id,
  }
}

export function resolveSuccessFields(data: unknown): data is ResolveResponse {
  return isContract(ResolveResponseSchema, data)
}

export function artifactGetSuccessFields(
  data: unknown,
): data is ArtifactGetResponse {
  return (
    isContract(ArtifactGetResponseSchema, data) ||
    artifactSourceSuccessFields(data)
  )
}
export function artifactVersionsSuccessFields(
  data: unknown,
): data is ArtifactVersionsResponse {
  return isContract(ArtifactVersionsResponseSchema, data)
}
function artifactSourceSuccessFields(
  data: unknown,
): data is ArtifactReadResponse {
  if (isContract(ArtifactReadResponseSchema, data)) return true
  // Released CLI payloads may omit metadata on individual version entries;
  // retain the established top-level compatibility check while the shared
  // schema remains the first validation path.
  if (!isRecord(data)) return false
  return (
    typeof data.id === 'string' &&
    typeof data.share_url === 'string' &&
    typeof data.version_id === 'string' &&
    (data.format === 'html' || data.format === 'markdown') &&
    typeof data.content === 'string' &&
    typeof data.size_bytes === 'number' &&
    typeof data.truncated === 'boolean' &&
    (typeof data.next_offset === 'number' || data.next_offset === null) &&
    (data.link_expires_at === undefined ||
      typeof data.link_expires_at === 'string' ||
      data.link_expires_at === null)
  )
}

export function artifactsListSuccessFields(
  data: unknown,
): data is ArtifactsListResponse {
  return isContract(ArtifactsListResponseSchema, data)
}

export function deleteSuccessFields(
  data: unknown,
): data is ArtifactDeleteResponse {
  return isContract(ArtifactDeleteResponseSchema, data)
}

export function downloadManifestFields(
  data: unknown,
): data is DownloadManifestResponse {
  return isContract(DownloadManifestResponseSchema, data)
}
