import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const SCHEMA_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../db/schema.sql',
)

type Opcode = { opcode: string; p1: number; p2: number; p3: number }

const FEW_ROWS = new Set(['audit_context', 'jwks', 'sqlite_sequence'])

/**
 * Callers that may read a table from end to end. Scheduled jobs visit every row
 * on purpose. Anything a page or an API call waits for needs an index on what
 * it was asked for; the exceptions say why theirs is not worth one yet.
 */
const MAY_READ_WHOLE_TABLES: Record<string, string> = {
  'app/modules/membership/bot-inventory.server.ts': 'scheduled job',
  'app/modules/membership/workspace-domain-claims.server.ts#listWorkspaceMigrationCandidates':
    'scheduled job',
  'app/modules/membership/workspace-migration-waits.server.ts': 'scheduled job',
  'app/services/api-token-expiry.server.ts': 'scheduled job',
  'app/services/billing/billing-usage.server.ts': 'scheduled job',
  'app/services/file-backup.server.ts': 'scheduled job',
  'app/services/reconcile.server.ts': 'scheduled job',
  'app/services/search-index/schedule.server.ts': 'scheduled job',
  'app/services/skill/skill-source.server.ts#followSkillSources':
    'scheduled job',
  'app/services/slack/slack-notifications.server.ts#processSlackNotificationOutbox':
    'scheduled job',
  'app/modules/membership/bot-members.server.ts#listWorkspaceBots':
    'a settings page; an index on versions by author would tax every publish',
  'app/modules/organize/project-lifecycle.server.ts#findLiveAgentCredentialHolder':
    'only when a project is deleted',
  'app/modules/sharing/access-requests.server.ts#countReceivedAccessRequests':
    'walks only pending requests; who handles one is worked out per request',
  'app/modules/sharing/access-requests.server.ts#listReceivedAccessRequests':
    'walks only pending requests; who handles one is worked out per request',
  'app/services/auth/oauth-workspace-integration.server.ts#buildPlan':
    'only when a person moves to another workspace',
  'app/services/events.server.ts#readActivityRows':
    'the workspace-wide slices, which no page calls',
  'app/services/events.server.ts#readAddRunCandidates':
    'the workspace-wide slices, which no page calls',
  'app/services/events.server.ts#readOwnedViewEvents':
    'the workspace-wide slices, which no page calls',
  'app/services/events.server.ts#readProjectShareRows':
    'the workspace-wide slices, which no page calls',
  'app/services/search/search.server.ts#searchSuggestions':
    'owner names are matched by substring over the users table',
}

const reads = new Map<string, readonly string[]>()

const TYPE_HISTORY = /INDEX activities_type_\w+ \(type=\?\)$/u

let schema: DatabaseSync | undefined

// Plans come from a database of its own, so that a test counting its
// statements never counts these.
function schemaDatabase() {
  if (schema) return schema
  schema = new DatabaseSync(':memory:')
  schema.exec(readFileSync(SCHEMA_PATH, 'utf8'))
  return schema
}

/**
 * The tables a statement walks from end to end, read from its compiled program
 * so that an alias or a derived table cannot hide or fake one. A read of one
 * activity type counts too: it is every workspace's history of that type.
 */
export function wholeTableReads(query: string): readonly string[] {
  const known = reads.get(query)
  if (known) return known
  const sqlite = schemaDatabase()
  const tables = new Map(
    (
      sqlite
        .prepare('SELECT rootpage, tbl_name FROM sqlite_schema')
        .all() as Array<{ rootpage: number; tbl_name: string }>
    ).map((row) => [row.rootpage, row.tbl_name]),
  )
  const cursors = new Map<number, string | undefined>()
  const found = new Set<string>()
  const program = sqlite
    .prepare(`EXPLAIN ${query}`)
    .all() as unknown as Opcode[]
  for (const { opcode, p1, p2, p3 } of program) {
    if (opcode === 'OpenRead' || opcode === 'OpenWrite')
      cursors.set(p1, p3 === 0 ? tables.get(p2) : undefined)
    else if (opcode.startsWith('Open') || opcode === 'SorterOpen')
      cursors.delete(p1)
    else if (opcode === 'Rewind' || opcode === 'Last' || opcode === 'Count') {
      const table = cursors.get(p1)
      if (table && !FEW_ROWS.has(table)) found.add(table)
    }
  }
  const plan = sqlite
    .prepare(`EXPLAIN QUERY PLAN ${query}`)
    .all() as unknown as Array<{ detail: string }>
  if (plan.some(({ detail }) => TYPE_HISTORY.test(detail)))
    found.add('activities by type')
  const result = [...found]
  reads.set(query, result)
  return result
}

const APP_FRAME =
  /at (?:async )?(?:(\S+) .*?)?\(?(?:file:\/\/)?\S*?\/apps\/web\/((?:app|workers)\/[^:)\s]+)/u

export function callingFunction(stack: string): string | null {
  for (const line of stack.split('\n')) {
    const [, name, file] = APP_FRAME.exec(line) ?? []
    if (!file || /^app\/(?:test|lib)\/|^app\/services\/db\.server/u.test(file))
      continue
    return /\.test\.tsx?$/u.test(file)
      ? null
      : `${file}#${(name ?? 'anonymous').replace('Module.', '')}`
  }
  return null
}

/** Fails the test whose product code walks a whole table to answer a read. */
export function rejectWholeTableRead(query: string) {
  if (!/^\s*(?:select|with)\b/iu.test(query)) return
  const tables = wholeTableReads(query)
  if (tables.length === 0) return
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 60
  const caller = callingFunction(new Error('caller').stack ?? '')
  Error.stackTraceLimit = limit
  if (
    caller === null ||
    caller in MAY_READ_WHOLE_TABLES ||
    caller.split('#')[0]! in MAY_READ_WHOLE_TABLES
  )
    return
  throw new Error(
    `${caller} reads all of ${tables.join(', ')}, so it slows down as every workspace grows. Start from an index on what was asked for (see modules/access and hot-query-rows-read.test.ts), or add the caller to MAY_READ_WHOLE_TABLES in app/test/whole-table-reads.ts with the reason.\n${query}`,
  )
}
