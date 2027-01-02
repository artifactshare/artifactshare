import { logErrorDiagnostic } from './error-diagnostics.server'
import { env } from 'cloudflare:workers'
import { Kysely } from 'kysely'
import type { DB } from '~/types/db'
import {
  ConcurrentD1Dialect,
  d1CompatibilityPlugin,
} from './d1-compatibility.server'
import { isProduction } from './hosts'

type FlagshipFlagsBinding = {
  getBooleanDetails(
    flagKey: string,
    defaultValue: boolean,
    context?: Record<string, string>,
  ): Promise<{ value: boolean; errorCode?: string | undefined }>
  getBooleanValue(
    flagKey: string,
    defaultValue: boolean,
    context?: Record<string, string>,
  ): Promise<boolean>
}

export type FlagSource = {
  APP_ENV?: string
  DEV_FLAGS?: string
  FLAGS?: Partial<FlagshipFlagsBinding>
  DB?: D1Database
}

const FEATURE_FLAGS = {
  'business-audit-log': { target: 'workspace' },
  'business-bot-limit': { target: 'workspace' },
  'github-app': { target: 'workspace' },
  maintenance: { target: 'host' },
  meetings: { target: 'workspace' },
  skills: { target: 'workspace' },
} as const satisfies Record<string, { target: FlagTarget }>

type FlagTarget = keyof FlagTargetContext

type FlagTargetContext = {
  workspace: { workspaceId: string }
  host: { hostname: string; pathname: string }
}

export type FeatureFlag = keyof typeof FEATURE_FLAGS

type TargetOf<F extends FeatureFlag> = (typeof FEATURE_FLAGS)[F]['target']

function flagshipContext(
  target: FlagTarget,
  context: FlagTargetContext[FlagTarget],
): Record<string, string> {
  if (target === 'workspace') {
    const { workspaceId } = context as FlagTargetContext['workspace']
    return { targetingKey: workspaceId, workspaceId }
  }
  const { hostname, pathname } = context as FlagTargetContext['host']
  return { targetingKey: hostname, hostname, pathname }
}

function isDevFlagEnabled(devFlags: string | undefined, flagKey: string) {
  return (devFlags ?? '').split(',').some((key) => key.trim() === flagKey)
}

async function readFlagKey(
  source: FlagSource,
  flagKey: string,
  context: Record<string, string>,
): Promise<boolean> {
  if (!source.FLAGS?.getBooleanDetails) {
    if (isProduction({ APP_ENV: source.APP_ENV ?? '' }))
      throw new Error('The FLAGS binding is missing in production')
    return isDevFlagEnabled(source.DEV_FLAGS, flagKey)
  }
  const { value, errorCode } = await source.FLAGS.getBooleanDetails(
    flagKey,
    false,
    context,
  )
  if (errorCode) throw new Error(`Flagship could not evaluate: ${errorCode}`)
  return value
}

export async function isFlagKeyOn(
  source: FlagSource,
  flagKey: string,
  context: Record<string, string>,
): Promise<boolean> {
  if (typeof source.FLAGS?.getBooleanValue !== 'function') {
    if (isProduction({ APP_ENV: source.APP_ENV ?? '' })) {
      console.error('feature_flag_binding_missing_in_production', flagKey)
      return false
    }
    return isDevFlagEnabled(source.DEV_FLAGS, flagKey)
  }
  try {
    return await source.FLAGS.getBooleanValue(flagKey, false, context)
  } catch (error) {
    logErrorDiagnostic('feature_flag_evaluation_failed', error, { flagKey })
    return false
  }
}

async function readWorkspaceGrant(
  database: D1Database,
  flag: FeatureFlag,
  workspaceId: string,
): Promise<boolean> {
  const db = new Kysely<DB>({
    dialect: new ConcurrentD1Dialect({ database }),
    plugins: [d1CompatibilityPlugin],
  })
  const row = await db
    .selectFrom('workspace_feature_grants')
    .select('flag')
    .where('workspace_id', '=', workspaceId)
    .where('flag', '=', flag)
    .executeTakeFirst()
  return row !== undefined
}

async function hasWorkspaceGrant(
  database: D1Database | undefined,
  flag: FeatureFlag,
  workspaceId: string,
): Promise<boolean> {
  if (!database) return false
  try {
    return await readWorkspaceGrant(database, flag, workspaceId)
  } catch (error) {
    logErrorDiagnostic('feature_flag_grant_lookup_failed', error, {
      flagKey: flag,
    })
    return false
  }
}

// invariant: throws when the answer is unknown, so a caller that deletes data
// on "off" never acts on a failed lookup (test: apps/web/workers/workspace-access-log.test.ts).
export async function readWorkspaceFlag(
  flag: FeatureFlag,
  workspaceId: string,
  source: FlagSource & { DB: D1Database } = env,
): Promise<boolean> {
  const context = flagshipContext('workspace', { workspaceId })
  return (
    (await readFlagKey(source, flag, context)) ||
    (await readWorkspaceGrant(source.DB, flag, workspaceId))
  )
}

export async function isFlagOn<F extends FeatureFlag>(
  flag: F,
  context: FlagTargetContext[TargetOf<F>],
  source: FlagSource = env,
): Promise<boolean> {
  const target = FEATURE_FLAGS[flag].target
  if (await isFlagKeyOn(source, flag, flagshipContext(target, context)))
    return true
  if (target !== 'workspace') return false
  const { workspaceId } = context as FlagTargetContext['workspace']
  return hasWorkspaceGrant(source.DB, flag, workspaceId)
}
