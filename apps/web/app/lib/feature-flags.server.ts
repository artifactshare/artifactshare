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
  'bot-members': { target: 'workspace' },
  'business-bot-limit': { target: 'workspace' },
  'github-app': { target: 'workspace' },
  'left-nav': { target: 'workspace' },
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

async function hasWorkspaceGrant(
  database: D1Database | undefined,
  flag: FeatureFlag,
  workspaceId: string,
): Promise<boolean> {
  if (!database) return false
  try {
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
  } catch (error) {
    logErrorDiagnostic('feature_flag_grant_lookup_failed', error, {
      flagKey: flag,
    })
    return false
  }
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
