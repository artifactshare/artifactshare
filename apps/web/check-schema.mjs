import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import {
  partitionMigrationNames,
  rebuildBaselineUrl,
} from './db/rebuild-baseline.mjs'

// db/schema.sql is a hand-maintained reference of the current schema; it is NOT
// applied at runtime (migrations are). Nothing else enforces that the two agree,
// so this guard rebuilds the schema from db/migrations/ and from db/schema.sql in
// memory and fails if they diverge in tables, columns, indexes, or triggers.
//
// Columns are compared as a set (order-insensitive): a column added by ALTER TABLE
// lands at the end of the migrated table but inline in schema.sql, and that
// cosmetic ordering difference must not trip the check.

const migrationsDir = fileURLToPath(new URL('./db/migrations', import.meta.url))
const schemaPath = fileURLToPath(new URL('./db/schema.sql', import.meta.url))
function applySql(statements) {
  const db = new DatabaseSync(':memory:')
  for (const sql of statements) db.exec(sql)
  return db
}

function fromMigrations() {
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  const { afterBaseline } = partitionMigrationNames(files)
  return applySql([
    readFileSync(fileURLToPath(rebuildBaselineUrl), 'utf8'),
    ...afterBaseline.map((f) => readFileSync(join(migrationsDir, f), 'utf8')),
  ])
}

function fromSchema() {
  return applySql([readFileSync(schemaPath, 'utf8')])
}

// Named tables, indexes, and triggers. Excludes sqlite_* internals and rows
// without DDL (autoindexes backing UNIQUE/PRIMARY KEY have no sql).
function namedObjects(db) {
  return new Set(
    db
      .prepare(
        "SELECT type || ' ' || name AS o FROM sqlite_master" +
          " WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'",
      )
      .all()
      .map((r) => r.o),
  )
}

function tableNames(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'" +
        " AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((r) => r.name)
}

function tableColumns(db, table) {
  return new Set(
    db
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .map(
        (c) =>
          `${c.name} ${c.type} notnull=${c.notnull} dflt=${c.dflt_value} pk=${c.pk}`,
      ),
  )
}

function createTableSql(db, table) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table)
  return row?.sql ?? null
}

const migrated = fromMigrations()
const declared = fromSchema()
const problems = []

const migObjs = namedObjects(migrated)
const schemaObjs = namedObjects(declared)
for (const o of migObjs) {
  if (!schemaObjs.has(o)) {
    problems.push(`missing from db/schema.sql: ${o} (produced by migrations)`)
  }
}
for (const o of schemaObjs) {
  if (!migObjs.has(o)) {
    problems.push(`stale in db/schema.sql: ${o} (not produced by migrations)`)
  }
}

const tables = [
  ...new Set([...tableNames(migrated), ...tableNames(declared)]),
].toSorted()
for (const t of tables) {
  // Skip tables whose very presence already differs; reported above.
  if (!migObjs.has(`table ${t}`) || !schemaObjs.has(`table ${t}`)) continue
  const migCols = tableColumns(migrated, t)
  const schemaCols = tableColumns(declared, t)
  for (const c of migCols) {
    if (!schemaCols.has(c))
      problems.push(`db/schema.sql ${t}: missing column [${c}]`)
  }
  for (const c of schemaCols) {
    if (!migCols.has(c))
      problems.push(`db/schema.sql ${t}: extra column [${c}]`)
  }
}

// Resource bindings and device codes rely on UNIQUE constraints, including
// SQLite's unnamed autoindexes (which namedObjects deliberately excludes).
for (const table of [
  'accounts',
  'deviceCode',
  'oauthClient',
  'oauthResource',
  'oauthClientResource',
  'oauthRefreshToken',
  'oauthAccessToken',
  'oauthConsent',
]) {
  const constraints = (db) => {
    const unique = []
    for (const index of db.prepare(`PRAGMA index_list("${table}")`).all()) {
      if (!index.unique) continue
      unique.push(
        db
          .prepare(`PRAGMA index_info("${index.name}")`)
          .all()
          .map((column) => column.name)
          .join(','),
      )
    }
    unique.sort()
    const foreignKeys = db
      .prepare(`PRAGMA foreign_key_list("${table}")`)
      .all()
      .map((fk) => `${fk.from}:${fk.table}.${fk.to}:${fk.on_delete}`)
      .sort()
    return JSON.stringify({ unique, foreignKeys })
  }
  if (constraints(migrated) !== constraints(declared)) {
    problems.push(
      `db/schema.sql ${table}: UNIQUE or foreign-key constraints differ from migrations`,
    )
  }
}

const migratedShareablesSql = createTableSql(migrated, 'shareables')
const declaredShareablesSql = createTableSql(declared, 'shareables')
if (migratedShareablesSql !== declaredShareablesSql) {
  problems.push(
    'db/schema.sql shareables: CREATE TABLE SQL differs from migrations',
  )
}

const migratedSlackChannelsSql = createTableSql(
  migrated,
  'container_slack_channels',
)
const declaredSlackChannelsSql = createTableSql(
  declared,
  'container_slack_channels',
)
if (migratedSlackChannelsSql !== declaredSlackChannelsSql) {
  problems.push(
    'db/schema.sql container_slack_channels: CREATE TABLE SQL differs from migrations',
  )
}
if (
  !declaredShareablesSql?.includes(
    "CHECK (visibility IN ('private', 'workspace', 'project', 'link'))",
  )
) {
  problems.push(
    'db/schema.sql shareables.visibility: missing CHECK for private | workspace | project | link',
  )
}

const schemaTypesPath = fileURLToPath(
  new URL('./app/types/db-schema.generated.ts', import.meta.url),
)
function typeKey(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : `'${name}'`
}
function schemaTypesSource(db) {
  const lines = [
    '// Generated by check-schema.mjs --write from db/migrations. Do not edit.',
    'export interface SchemaColumns {',
  ]
  for (const table of tableNames(db)) {
    if (table.startsWith('_cf_') || table.startsWith('d1_')) continue
    lines.push(`  ${typeKey(table)}: {`)
    const columns = db
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .toSorted((a, b) => a.name.localeCompare(b.name))
    for (const column of columns) {
      const nullable = column.notnull === 0 && column.pk === 0
      lines.push(
        `    ${typeKey(column.name)}: ${nullable ? "'nullable'" : "'notnull'"}`,
      )
    }
    lines.push('  }')
  }
  lines.push('}', '')
  return lines.join('\n')
}
const expectedSchemaTypes = schemaTypesSource(migrated)
if (process.argv.includes('--write')) {
  writeFileSync(schemaTypesPath, expectedSchemaTypes)
} else if (
  !existsSync(schemaTypesPath) ||
  readFileSync(schemaTypesPath, 'utf8') !== expectedSchemaTypes
) {
  problems.push(
    'app/types/db-schema.generated.ts is stale: run node apps/web/check-schema.mjs --write',
  )
}

if (problems.length > 0) {
  console.error('db/schema.sql is out of sync with db/migrations/:')
  for (const p of problems) console.error(`- ${p}`)
  console.error(
    '\nUpdate db/schema.sql to match the current migrations' +
      ' (it is the hand-maintained schema reference).',
  )
  process.exit(1)
}

console.log('db/schema.sql matches db/migrations/.')
