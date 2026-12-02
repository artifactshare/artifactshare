import type {
  CliError,
  CliOptions,
  CredentialSource,
  GlobalConfig,
  ProfileCredentialKind,
  ProjectConfig,
} from './types.js'
import { baseUrlOf, isLocalHostname } from './api.js'
import { BOT_TOKEN_PREFIX, CLI_INVOCATION, TOKEN_ENV_VAR } from './constants.js'
import type { ProjectConfigResolution } from './destination.js'
import {
  authRecoveryDetails,
  authRequiredError,
  botTokenNotImportedError,
  tokensUrl,
  validationError,
} from './errors.js'
import { nonEmpty, readGlobalConfig, readProfileToken } from './token-store.js'

export type CredentialResolution =
  | {
      ok: true
      token: string
      source: Extract<
        CredentialSource,
        | 'env'
        | 'token_option'
        | 'profile'
        | 'local_config'
        | 'project_config'
        | 'global_profile'
      >
      profile?: string
      profileCredentialKind?: ProfileCredentialKind
      botProfile?: boolean
      error?: never
    }
  | {
      ok: false
      source: CredentialSource
      profile?: string
      error: CliError
      token?: never
    }

export async function resolveCredential(
  options: CliOptions,
  projectInput: ProjectConfigResolution | ProjectConfig | null = null,
): Promise<CredentialResolution> {
  const envToken = nonEmpty(process.env.ARTIFACTSHARE_TOKEN)
  const optionToken = nonEmpty(options.token)
  const profile = nonEmpty(options.profile)

  if (profile && (envToken || optionToken)) {
    const source = envToken ? 'env' : 'token_option'
    return {
      ok: false,
      source,
      profile,
      error: validationError(
        'Choose either --profile or a bearer token.',
        'Remove --profile, unset ARTIFACTSHARE_TOKEN, or remove --token before retrying.',
      ),
    }
  }

  const bearer = optionToken
    ? { source: 'token_option' as const, token: optionToken }
    : envToken
      ? { source: 'env' as const, token: envToken }
      : null
  if (bearer?.token.startsWith(BOT_TOKEN_PREFIX)) {
    return {
      ok: false,
      source: bearer.source,
      error: botTokenNotImportedError(bearer.source),
    }
  }
  if (bearer) return { ok: true, ...bearer }

  const globalConfig = await readGlobalConfig()
  if (profile) {
    return bindBaseUrl(
      options,
      await resolveProfileCredential(
        'profile',
        profile,
        options,
        globalConfig,
        null,
        null,
      ),
    )
  }

  const project = normalizeProjectInput(projectInput)
  const projectProfile = nonEmpty(project.config?.default_profile)
  if (projectProfile) {
    const source = project.kind === 'local' ? 'local_config' : 'project_config'
    return bindBaseUrl(
      options,
      await resolveProfileCredential(
        source,
        projectProfile,
        options,
        globalConfig,
        project.path,
        project.kind,
      ),
    )
  }

  const globalProfile = nonEmpty(globalConfig?.default_profile)
  if (globalProfile)
    return bindBaseUrl(
      options,
      await resolveProfileCredential(
        'global_profile',
        globalProfile,
        options,
        globalConfig,
        null,
        null,
      ),
    )

  return {
    ok: false,
    source: 'none',
    error: authRequiredError(baseUrlOf(options)),
  }
}

function normalizeProjectInput(
  projectInput: ProjectConfigResolution | ProjectConfig | null,
): ProjectConfigResolution {
  if (!projectInput) {
    return {
      config: null,
      raw: null,
      kind: null,
      path: null,
      directory: null,
    }
  }
  if ('kind' in projectInput) return projectInput
  return {
    config: projectInput,
    raw: projectInput,
    kind: 'shared',
    path: null,
    directory: null,
  }
}

type ProfileCredentialResolution = {
  resolution: CredentialResolution
  // The profile's own base URL when the resolution chose it, else null.
  baseUrlOverride: string | null
}

// A profile's own base URL wins only when the command named none itself.
function profileBaseUrlOverride(
  options: CliOptions,
  globalConfig: GlobalConfig | null,
  profile: string,
): string | null {
  const profileBaseUrl = nonEmpty(globalConfig?.profiles?.[profile]?.base_url)
  if (
    !profileBaseUrl ||
    nonEmpty(options.baseUrl) ||
    nonEmpty(process.env.ARTIFACTSHARE_BASE_URL)
  ) {
    return null
  }
  return profileBaseUrl
}

// resolveCredential's callers keep reading `options.baseUrl` after it returns,
// because every later request derives its URL from the same options object. So
// the chosen base URL is written back here, at the one boundary that owns
// `options`, and the resolution itself only reads what it was handed.
function bindBaseUrl(
  options: CliOptions,
  resolved: ProfileCredentialResolution,
): CredentialResolution {
  if (resolved.baseUrlOverride) options.baseUrl = resolved.baseUrlOverride
  return resolved.resolution
}

async function resolveProfileCredential(
  source: Extract<
    CredentialSource,
    'profile' | 'local_config' | 'project_config' | 'global_profile'
  >,
  profile: string,
  options: CliOptions,
  globalConfig: GlobalConfig | null,
  configPath: string | null,
  configKind: 'local' | 'shared' | null,
): Promise<ProfileCredentialResolution> {
  const baseUrlOverride = profileBaseUrlOverride(options, globalConfig, profile)
  const profileOptions: CliOptions = baseUrlOverride
    ? { ...options, baseUrl: baseUrlOverride }
    : options
  const stored = await readProfileToken(profile, profileOptions)
  if (stored.ok) {
    return {
      baseUrlOverride,
      resolution: {
        ok: true,
        source,
        profile,
        token: stored.token,
        profileCredentialKind: stored.credential.kind,
        botProfile: globalConfig?.profiles?.[profile]?.kind === 'bot',
      },
    }
  }
  return {
    baseUrlOverride,
    resolution: await profileAuthRequired(
      source,
      profile,
      stored.reason,
      profileOptions,
      globalConfig,
      configPath,
      configKind,
    ),
  }
}

async function profileAuthRequired(
  source: Extract<
    CredentialSource,
    'profile' | 'local_config' | 'project_config' | 'global_profile'
  >,
  profile: string,
  reason: 'missing' | 'unavailable' | 'legacy',
  options: CliOptions,
  globalConfig: GlobalConfig | null,
  configPath: string | null,
  configKind: 'local' | 'shared' | null,
): Promise<CredentialResolution> {
  const baseUrl = baseUrlOf(options)
  const url = tokensUrl(baseUrl)
  const error = authRequiredError(baseUrl)
  const why =
    reason === 'unavailable'
      ? `No safe token store is available for profile "${profile}".`
      : reason === 'legacy'
        ? `The saved credential for profile "${profile}" uses an old format.`
        : `No saved credential was found for profile "${profile}".`
  const alternative = await findAlternativeProfileWithToken(
    globalConfig,
    options,
    profile,
  )
  const details: Record<string, unknown> = {
    ...authRecoveryDetails(
      baseUrl,
      `${CLI_INVOCATION} login --profile ${profile}`,
    ),
    credential_source: source,
    profile,
  }
  if (configPath) {
    details.config_path = configPath
    if (configKind) details.config_kind = configKind
  }

  if (alternative) {
    const switchHint = profileSwitchHint(alternative)
    return {
      ok: false,
      source,
      profile,
      error: {
        ...error,
        why,
        hint: `${switchHint} Or with a user present run ${CLI_INVOCATION} login --profile ${profile}; the saved authorization preset is reused. In CI, issue a token at ${url} and inject ${TOKEN_ENV_VAR}. Shared agent platforms use a workspace-managed bot outside the model sandbox.`,
        agent_recoverable: true,
        requires_human: false,
        recovery: {
          kind: 'run_command',
          command: `${CLI_INVOCATION} profiles use ${alternative}`,
        },
        details: {
          ...details,
          alternative_profile: alternative,
          suggested_profile_command: `${CLI_INVOCATION} profiles use ${alternative}`,
        },
      },
    }
  }

  return {
    ok: false,
    source,
    profile,
    error: {
      ...error,
      why,
      hint: `With a user present, run ${CLI_INVOCATION} login --profile ${profile}; the saved authorization preset is reused. In CI, issue a token at ${url} and inject ${TOKEN_ENV_VAR}. Shared agent platforms use a workspace-managed bot outside the model sandbox.`,
      details,
    },
  }
}

function profileSwitchHint(profile: string): string {
  return `Run with --profile ${profile}, init --profile ${profile}, or profiles use ${profile}.`
}

async function findAlternativeProfileWithToken(
  globalConfig: GlobalConfig | null,
  options: CliOptions,
  excludeProfile: string,
): Promise<string | null> {
  const profiles = globalConfig?.profiles ?? {}
  const candidates: Array<{ name: string; localDev: boolean }> = []
  for (const name of Object.keys(profiles)) {
    if (name === excludeProfile) continue
    const baseUrl = nonEmpty(profiles[name]?.base_url) ?? baseUrlOf(options)
    candidates.push({ name, localDev: isLocalDevUrl(baseUrl) })
  }
  if (candidates.length === 0) return null
  candidates.sort((left, right) => {
    if (left.localDev !== right.localDev) return left.localDev ? 1 : -1
    return left.name.localeCompare(right.name)
  })
  for (const candidate of candidates) {
    const baseUrl =
      nonEmpty(profiles[candidate.name]?.base_url) ?? baseUrlOf(options)
    const stored = await readProfileToken(candidate.name, {
      ...options,
      baseUrl,
    })
    if (stored.ok) return candidate.name
  }
  return null
}

function isLocalDevUrl(baseUrl: string): boolean {
  try {
    return isLocalHostname(new URL(baseUrl).hostname)
  } catch {
    return false
  }
}

export async function resolveEffectiveDefaultProfile(
  projectInput: ProjectConfigResolution | ProjectConfig | null = null,
): Promise<{
  profile: string | null
  source: 'local' | 'project' | 'global' | 'none'
  path: string | null
}> {
  const project = normalizeProjectInput(projectInput)
  const projectProfile = nonEmpty(project.config?.default_profile)
  if (projectProfile) {
    return {
      profile: projectProfile,
      source: project.kind === 'local' ? 'local' : 'project',
      path: project.path,
    }
  }
  const globalConfig = await readGlobalConfig()
  const globalProfile = nonEmpty(globalConfig?.default_profile)
  if (globalProfile) {
    return { profile: globalProfile, source: 'global', path: null }
  }
  return { profile: null, source: 'none', path: null }
}
