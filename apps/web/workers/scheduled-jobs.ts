import { runWithAuditSource } from '../app/lib/audit-source.server'
import { logErrorDiagnostic } from '../app/lib/error-diagnostics.server'
import { nanoid } from 'nanoid'
import type { Kysely } from 'kysely'
import type { DB } from '../app/types/db'
import {
  createStripeClient,
  type BillingEnv,
} from '../app/services/billing/billing.server'
import { runBotInventory } from '../app/modules/membership'
import { expireUnusedApiTokens } from '../app/services/api-token-expiry.server'
import { cleanupExpiredCliRotationReplays } from '../app/services/cli/cli-refresh-credentials.server'
import { cleanupExpiredSignInEvents } from '../app/services/auth/sign-in-events.server'
import { cleanupExpiredCreateRequests } from '../app/services/create-requests.server'
import { APEX_HOST } from '../app/lib/hosts'
import { createDb } from '../app/services/db.server'
import {
  cleanupExpiredAnonymousViewSignals,
  cleanupExpiredLinkPublications,
} from '../app/modules/sharing'
import {
  runReconciliation,
  type ReconciliationOptions,
} from '../app/services/reconcile.server'
import {
  dispatchWorkspaceSearch,
  type SearchEnvironment,
} from '../app/services/search-index/schedule.server'
import { cleanupExpiredSandboxTokenUses } from '../app/services/sandbox/sandbox-jti.server'
import { drainDeceptionSignals } from '../app/services/security/security-deception.server'
import { followSkillSources } from '../app/services/skill/skill-source.server'
import { purgeDecidedNotes } from '../app/services/skill-early-access/requests.server'
import { processSlackNotificationOutbox } from '../app/services/slack/slack-notifications.server'

export type ScheduledWorkerEnv = Pick<
  Cloudflare.Env,
  'BETTER_AUTH_URL' | 'SLACK_ALERT_WEBHOOK_URL' | 'BUCKET' | keyof BillingEnv
> &
  Partial<Pick<Cloudflare.Env, 'EMAIL'>> &
  SearchEnvironment

export type ScheduledJob = 'reconciliation' | 'slack-notifications'

type ScheduledRun = {
  db: Kysely<DB>
  env: ScheduledWorkerEnv
  at: Date
}

// cloudflare.config.ts の本番の cron と 1 対 1 で対応する表。公開用の設定は
// ローカルとプレビュー用で、*/5 だけを持つ。
// 「*/5 以外は全部 reconciliation」だと、reconciliation の cron を 0 17 から
// 0 18 に書き換えてもテストが通ってしまい、cron の打ち間違いも本番で
// reconciliation として走る。表にない cron は null を返し、呼び出し側に
// 判断させる。
// Map, not a plain object: an object lookup answers for every prototype key,
// so scheduledJobForCron('toString') would return a function instead of null.
const SCHEDULED_JOB_BY_CRON = new Map<string, ScheduledJob>([
  ['*/5 * * * *', 'slack-notifications'],
  ['0 17 * * *', 'reconciliation'],
])

export function scheduledJobForCron(cron: string): ScheduledJob | null {
  return SCHEDULED_JOB_BY_CRON.get(cron) ?? null
}

const EVERY_CRON_CLEANUPS: ReadonlyArray<{
  failure: string
  run: (run: ScheduledRun) => Promise<unknown>
}> = [
  {
    failure: 'cli_rotation_replay_cleanup_failed',
    run: ({ db, at }) => cleanupExpiredCliRotationReplays(db, at.toISOString()),
  },
  {
    failure: 'link_publication_cleanup_failed',
    run: ({ db, at }) => cleanupExpiredLinkPublications(db, at.toISOString()),
  },
  {
    failure: 'create_request_cleanup_failed',
    run: ({ db, at }) => cleanupExpiredCreateRequests(db, at.toISOString()),
  },
]

const SCHEDULED_JOBS: Record<
  ScheduledJob,
  (run: ScheduledRun) => Promise<void>
> = {
  'slack-notifications': runFrequentJobs,
  reconciliation: runDailyReconciliation,
}

export function runScheduled(
  cron: string,
  env: ScheduledWorkerEnv,
  scheduledTime: number,
): Promise<void> {
  return runWithAuditSource({ via: 'system', actorUserId: null }, () =>
    runScheduledJobs(cron, env, scheduledTime),
  )
}

async function runScheduledJobs(
  cron: string,
  env: ScheduledWorkerEnv,
  scheduledTime: number,
): Promise<void> {
  const run: ScheduledRun = { db: createDb(), env, at: new Date(scheduledTime) }
  await Promise.all(
    EVERY_CRON_CLEANUPS.map((cleanup) => logFailure(cleanup, run)),
  )
  const job = scheduledJobForCron(cron)
  if (job === null) {
    // A cron the deploy config added without a job here. Doing nothing
    // would lose whichever work that trigger was added for, with no
    // trace, so say which cron it was and fall back to the daily
    // reconciliation: its steps are idempotent, and a run too many
    // costs work rather than correctness.
    console.error('scheduled_cron_unmapped', { cron })
  }
  await SCHEDULED_JOBS[job ?? 'reconciliation'](run)
}

async function runFrequentJobs(run: ScheduledRun): Promise<void> {
  const { db, env, at } = run
  const [search, outbox, deception] = await Promise.allSettled([
    Promise.resolve().then(() => dispatchWorkspaceSearch(db, env)),
    Promise.resolve().then(() =>
      processSlackNotificationOutbox(db, {
        origin: env.BETTER_AUTH_URL,
        now: at,
        claimToken: nanoid(),
      }),
    ),
    Promise.resolve().then(() =>
      drainDeceptionSignals(db, env.SLACK_ALERT_WEBHOOK_URL),
    ),
    logFailure(
      {
        failure: 'skill_source_follow_failed',
        run: () => followSkillSources(db, at),
      },
      run,
    ),
  ])
  if (deception.status === 'rejected')
    console.error('security_deception_scheduled_failed')
  if (search.status === 'rejected')
    throw new Error('workspace_search_scheduled_failed')
  if (outbox.status === 'rejected') throw outbox.reason
  if (deception.status === 'rejected')
    throw new Error('security_deception_scheduled_failed')
}

async function runDailyReconciliation(run: ScheduledRun): Promise<void> {
  await logFailure(
    {
      failure: 'skill_early_access_note_purge_failed',
      run: ({ db, at }) => purgeDecidedNotes(db, at),
    },
    run,
  )
  await logFailure(
    {
      failure: 'link_abuse_signal_cleanup_failed',
      run: ({ db, at }) => cleanupExpiredAnonymousViewSignals(db, at),
    },
    run,
  )
  await logFailure(
    {
      failure: 'sign_in_event_cleanup_failed',
      run: ({ db, at }) => cleanupExpiredSignInEvents(db, at),
    },
    run,
  )
  await logFailure(
    {
      failure: 'sandbox_token_cleanup_failed',
      run: ({ db, at }) => cleanupExpiredSandboxTokenUses(db, at),
    },
    run,
  )
  await logFailure(
    {
      failure: 'bot_inventory_failed',
      run: ({ db, env, at }) =>
        runBotInventory(db, {
          now: at,
          origin: env.BETTER_AUTH_URL,
          sendEmail: noticeSender(env),
        }),
    },
    run,
  )
  await logFailure(
    {
      failure: 'api_token_expiry_failed',
      run: ({ db, env, at }) =>
        expireUnusedApiTokens(db, {
          now: at,
          origin: env.BETTER_AUTH_URL,
          sendEmail: noticeSender(env),
        }),
    },
    run,
  )
  await reconcile(run)
}

function noticeSender({ EMAIL: email }: ScheduledWorkerEnv) {
  if (!email) return null
  return async (message: { to: string; subject: string; text: string }) => {
    await email.send({ ...message, from: `noreply@${APEX_HOST}` })
  }
}

export function reconcileNow(env: ScheduledWorkerEnv, at: Date): Promise<void> {
  return reconcile({ db: createDb(), env, at })
}

async function reconcile({ db, env, at }: ScheduledRun): Promise<void> {
  await runReconciliation(db, env.BUCKET, at, reconciliationOptionsFromEnv(env))
}

function reconciliationOptionsFromEnv(
  env: Pick<Cloudflare.Env, keyof BillingEnv>,
): ReconciliationOptions {
  const options: ReconciliationOptions = {}
  if (env.STRIPE_SECRET_KEY) {
    options.stripe = createStripeClient(env)
    options.overageProductId = env.STRIPE_PRODUCT_STORAGE_OVERAGE
  }
  return options
}

async function logFailure(
  task: { failure: string; run: (run: ScheduledRun) => Promise<unknown> },
  run: ScheduledRun,
): Promise<void> {
  try {
    await task.run(run)
  } catch (error) {
    logErrorDiagnostic(task.failure, error)
  }
}
