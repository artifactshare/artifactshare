import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import {
  prepareDevEnvironment,
  prepareCerts,
  certificateSupportsDevelopmentHosts,
  databaseObjectNames,
  resetStatements,
  schemaObjectDefinitions,
  schemaObjectNames,
  assertSupportedSchema,
  normalizeDefinition,
  LOCAL_DATABASE_ID,
  localDatabaseArgs,
  sqlChunks,
  DEV_SERVICES,
  parseCliArgs,
  selectMissingDevServices,
  serviceIdentityMatches,
  missingStaticSiteFixtures,
  prepareFixtures,
  STATIC_SITE_FIXTURE_NAMES,
  buildErrorLines,
} from './dev-setup.mjs'

test('dev launcher reuses healthy services and starts only missing siblings', async () => {
  const { missing, reused } = await selectMissingDevServices(
    DEV_SERVICES,
    ({ name }) => name === 'app',
  )

  assert.deepEqual(
    reused.map(({ name }) => name),
    ['app'],
  )
  assert.deepEqual(
    missing.map(({ name }) => name),
    ['og-image', 'sandbox'],
  )
})

test('dev launcher starts the complete topology when no service is running', async () => {
  const { missing, reused } = await selectMissingDevServices(
    DEV_SERVICES,
    () => false,
  )

  assert.equal(reused.length, 0)
  assert.deepEqual(
    missing.map(({ name }) => name),
    ['og-image', 'app', 'sandbox'],
  )
})

test('dev launcher accepts only the expected service identity', () => {
  const expected = {
    status: 200,
    contentType: 'text/html',
    body: 'Local dev sign-in',
  }

  assert.equal(
    serviceIdentityMatches(expected, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<h1>Local dev sign-in</h1>',
    }),
    true,
  )
  assert.equal(
    serviceIdentityMatches(expected, {
      status: 200,
      contentType: 'text/html',
      body: '<h1>Another application</h1>',
    }),
    false,
  )
})

test('localDatabaseArgs uses the shared default persist directory', () => {
  assert.deepEqual(localDatabaseArgs(), [
    LOCAL_DATABASE_ID,
    '--local',
    '--persist-to',
    '.wrangler/state',
  ])
})

test('sqlChunks keeps each chunk under the argument limit', () => {
  assert.deepEqual(sqlChunks(['select 1', 'select 2', 'select 3'], 20), [
    'select 1;\nselect 2',
    'select 3',
  ])
})

test('localDatabaseArgs resolves an explicit persist directory from cwd', () => {
  assert.equal(
    localDatabaseArgs('tmp/check')[3],
    resolve(process.cwd(), 'tmp/check'),
  )
})

test('localDatabaseArgs resolves an explicitly provided default-looking persist directory', () => {
  assert.notEqual(
    localDatabaseArgs('.wrangler/state')[3],
    localDatabaseArgs()[3],
  )
  assert.equal(
    localDatabaseArgs('.wrangler/state')[3],
    resolve(process.cwd(), '.wrangler/state'),
  )
})

test('resetStatements uses database DDL for dependency order', () => {
  assert.deepEqual(
    resetStatements([
      {
        type: 'table',
        name: 'workspaces',
        sql: 'CREATE TABLE workspaces (id TEXT);',
      },
      {
        type: 'table',
        name: 'users',
        sql: 'CREATE TABLE users (workspace_id TEXT REFERENCES workspaces(id));',
      },
    ]),
    ['DROP TABLE IF EXISTS "users";', 'DROP TABLE IF EXISTS "workspaces";'],
  )
})

test('resetStatements puts users before workspaces for the application schema', () => {
  const schema = readFileSync(
    new URL('../apps/web/db/schema.sql', import.meta.url),
    'utf8',
  )
  const statements = resetStatements([
    {
      type: 'table',
      name: 'workspaces',
      sql: 'CREATE TABLE workspaces (id TEXT);',
    },
    {
      type: 'table',
      name: 'users',
      sql: 'CREATE TABLE users (workspace_id TEXT REFERENCES workspaces(id));',
    },
  ])
  assert.ok(
    statements.indexOf('DROP TABLE IF EXISTS "users";') <
      statements.indexOf('DROP TABLE IF EXISTS "workspaces";'),
  )
})

test('resetStatements reverses declaration order when dependencies cycle', () => {
  const schema =
    'CREATE TABLE first (other TEXT REFERENCES second(id)); CREATE TABLE second (other TEXT REFERENCES first(id));'
  assert.deepEqual(
    resetStatements([
      { type: 'table', name: 'first', sql: schema.split(';')[0] + ';' },
      { type: 'table', name: 'second', sql: schema.split(';')[1] + ';' },
    ]),
    ['DROP TABLE IF EXISTS "second";', 'DROP TABLE IF EXISTS "first";'],
  )
})

test('resetStatements ignores REFERENCES inside comments in stored DDL', () => {
  // SQLite keeps comments in sqlite_master.sql; a note must not create an edge.
  assert.deepEqual(
    resetStatements([
      {
        type: 'table',
        name: 'workspaces',
        sql: 'CREATE TABLE workspaces (\n  id TEXT -- REFERENCES users(id) は廃止\n);',
      },
      {
        type: 'table',
        name: 'users',
        sql: 'CREATE TABLE users (workspace_id TEXT REFERENCES workspaces(id));',
      },
    ]),
    ['DROP TABLE IF EXISTS "users";', 'DROP TABLE IF EXISTS "workspaces";'],
  )
})

test('schemaObjectNames extracts declarations without comments or body text', () => {
  assert.deepEqual(
    schemaObjectNames(`
      -- CREATE TABLE commented_out (id TEXT);
      CREATE TABLE IF NOT EXISTS users (id TEXT, note TEXT);
      CREATE UNIQUE INDEX users_email ON users(email);
      CREATE INDEX users_name ON users(name);
      CREATE TRIGGER users_audit AFTER INSERT ON users BEGIN
        SELECT 'CREATE TABLE fake (id TEXT)';
      END;
      /* CREATE TRIGGER also_commented ... */
    `),
    new Set(['users', 'users_email', 'users_name', 'users_audit']),
  )
})

test('schema parsing keeps declarations after comment markers in string literals', () => {
  const schema = `
    CREATE TRIGGER guard BEFORE INSERT ON users BEGIN
      SELECT RAISE(ABORT, 'cannot do this -- see docs /* example */');
    END;
    CREATE TABLE after_trigger (id TEXT);
  `
  assert.equal(schemaObjectNames(schema).has('after_trigger'), true)
  assert.equal(schemaObjectDefinitions(schema).has('after_trigger'), true)
})

test('schemaObjectNames includes known objects from the application schema', () => {
  const schema = schemaObjectNames(
    readFileSync(new URL('../apps/web/db/schema.sql', import.meta.url), 'utf8'),
  )
  assert.equal(schema.has('users'), true)
  assert.equal(schema.has('shareables'), true)
  assert.equal(schema.has('workspaces_stripe_subscription_id'), true)
})

test('databaseObjectNames detects missing and extra names by set difference', () => {
  const expected = new Set(['users', 'users_email'])
  const actual = databaseObjectNames([
    { type: 'table', name: 'users' },
    { type: 'index', name: 'users_name' },
    { type: 'table', name: 'd1_migrations' },
  ])
  assert.deepEqual(
    [...expected].filter((name) => !actual.has(name)),
    ['users_email'],
  )
  assert.deepEqual(
    [...actual].filter((name) => !expected.has(name)),
    ['users_name'],
  )
})

test('schema definition normalization detects added columns', () => {
  const expected = schemaObjectDefinitions(
    'CREATE TABLE users (id TEXT, name TEXT);',
  ).get('users')
  const actual = schemaObjectDefinitions(
    'CREATE TABLE users (id TEXT, name TEXT, email TEXT);',
  ).get('users')
  assert.notEqual(expected.replace(/\s+/g, ' '), actual.replace(/\s+/g, ' '))
})

test('normalizeDefinition matches what SQLite stores', () => {
  // SQLite drops IF NOT EXISTS and upper-cases the leading keywords, with or
  // without IF NOT EXISTS present in the source.
  assert.equal(
    normalizeDefinition('CREATE TABLE IF NOT EXISTS users (id TEXT)'),
    'CREATE TABLE users (id TEXT)',
  )
  assert.equal(
    normalizeDefinition('create table users (id TEXT)'),
    'CREATE TABLE users (id TEXT)',
  )
  assert.equal(
    normalizeDefinition(
      'create  unique   index if not exists users_i on users(id)',
    ),
    'CREATE UNIQUE INDEX users_i on users(id)',
  )
})

test('assertSupportedSchema rejects declarations it cannot parse', () => {
  assert.throws(
    () =>
      assertSupportedSchema(
        'CREATE TABLE users (id TEXT); CREATE VIEW active AS SELECT * FROM users;',
      ),
    (error) =>
      error.recovery === 'input' &&
      /only TABLE, INDEX, and TRIGGER are supported/.test(error.message),
  )
})

test('assertSupportedSchema ignores CREATE inside string literals', () => {
  assertSupportedSchema(
    `CREATE TABLE users (id TEXT);
     CREATE TRIGGER users_guard BEFORE DELETE ON users
     BEGIN SELECT RAISE(ABORT, 'cannot CREATE another one'); END;`,
  )
})

test('assertSupportedSchema accepts the real schema', () =>
  assertSupportedSchema(
    readFileSync(new URL('../apps/web/db/schema.sql', import.meta.url), 'utf8'),
  ))

test('schemaObjectDefinitions keeps trigger bodies together', () => {
  const definitions = schemaObjectDefinitions(`
    CREATE TRIGGER audit AFTER INSERT ON users
    BEGIN
      SELECT 'body; BEGIN END';
      INSERT INTO audit_log VALUES (NEW.id);
    END;
  `)
  assert.equal(definitions.size, 1)
  assert.match(definitions.get('audit'), /INSERT INTO audit_log/)
})

test('application schema definitions match every declared object', () => {
  const schema = readFileSync(
    new URL('../apps/web/db/schema.sql', import.meta.url),
    'utf8',
  )
  const names = schemaObjectNames(schema)
  const definitions = schemaObjectDefinitions(schema)
  assert.equal(definitions.size, names.size)
  assert.deepEqual([...definitions.keys()].sort(), [...names].sort())
})

test('application schema includes complete definitions for all triggers', () => {
  const schema = readFileSync(
    new URL('../apps/web/db/schema.sql', import.meta.url),
    'utf8',
  )
  const definitions = schemaObjectDefinitions(schema)
  for (const name of [
    'project_share_defaults_project_only_insert',
    'project_share_defaults_project_only_update',
    'artifact_containers_no_delete_with_shareables',
  ]) {
    assert.match(definitions.get(name), /BEGIN[\s\S]+END$/)
  }
})

test('an argument mistake is not answered with a reset', () => {
  const result = prepareDevEnvironment({ target: 'nope' })
  assert.equal(result.ok, false)
  assert.match(result.reason, /Unknown --target value: nope/)
  // The hint must not echo the rejected value back at the caller.
  assert.equal(result.recoveryCommand.includes('nope'), false)
  assert.equal(result.recoveryCommand.includes('--reset'), false)
})

test('a failing mkcert keeps its output and the error it came from', () => {
  const directory = mkdtempSync(join(tmpdir(), 'artifactshare-dev-certs-'))
  const stub = join(directory, 'bin')
  const executable = join(stub, 'mkcert')
  const path = process.env.PATH
  try {
    mkdirSync(stub, { recursive: true })
    writeFileSync(
      executable,
      '#!/bin/sh\necho "mkcert: failed to load the CA key" >&2\nexit 1\n',
    )
    chmodSync(executable, 0o755)
    process.env.PATH = `${stub}${delimiter}${path}`
    assert.throws(
      () => prepareCerts(join(directory, '.dev-certs')),
      (error) =>
        error.recovery === 'input' &&
        /failed to load the CA key/.test(error.message) &&
        /failed to load the CA key/.test(error.cause?.stderr ?? ''),
    )
  } finally {
    process.env.PATH = path
    rmSync(directory, { recursive: true, force: true })
  }
})

// A stand-in for `pnpm exec wrangler d1 execute` that keeps one SQLite file per
// --persist-to directory (shared by both targets, as the real local D1 is) and
// records each call's arguments and registry/log environment.
function isolatedSetupFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'artifactshare-local-setup-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const bin = join(directory, 'bin')
  mkdirSync(bin)
  const calls = join(directory, 'calls.jsonl')
  const fake = join(directory, 'fake-wrangler.mjs')
  writeFileSync(
    fake,
    `import { DatabaseSync } from 'node:sqlite'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args[0] === 'fixtures:build') {
  console.error('Error: build broke')
  process.exit(Number(process.env.FAKE_FIXTURES_EXIT ?? 1))
}
const value = (flag) => args[args.indexOf(flag) + 1]
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, registry: process.env.CLOUDFLARE_DEV_REGISTRY_PATH, wranglerRegistry: process.env.WRANGLER_REGISTRY_PATH, logs: process.env.WRANGLER_LOG_PATH }) + '\\n')
const db = new DatabaseSync(join(value('--persist-to'), 'shared.sqlite'))
const sql = args.find((arg) => arg.startsWith('--sql=')).slice(6)
if (!sql.startsWith('select ')) {
  db.exec(sql)
  console.log(JSON.stringify([{ results: { columns: [], rows: [] } }]))
} else {
  const statement = db.prepare(sql)
  const columns = statement.columns().map((column) => column.name)
  const rows = statement.all().map((row) => columns.map((column) => row[column]))
  console.log(JSON.stringify([{ results: { columns, rows } }]))
}
`,
  )
  for (const [name, body] of [
    ['pnpm', `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`],
    [
      'mkcert',
      '#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -cert-file|-key-file) : > "$2"; shift;; esac; shift; done\n',
    ],
  ]) {
    writeFileSync(join(bin, name), body)
    chmodSync(join(bin, name), 0o755)
  }
  const path = process.env.PATH
  process.env.PATH = `${bin}${delimiter}${path}`
  t.after(() => {
    process.env.PATH = path
  })
  const persistTo = join(directory, 'persist')
  mkdirSync(persistTo)
  return {
    calls: () =>
      readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    options: {
      persistTo,
      fixtures: false,
      env: {
        ...process.env,
        CLOUDFLARE_DEV_REGISTRY_PATH: join(directory, 'registry'),
        WRANGLER_REGISTRY_PATH: join(directory, 'registry'),
        WRANGLER_LOG_PATH: join(directory, 'logs'),
      },
      paths: {
        certs: join(directory, 'certs'),
        vars: join(directory, '.dev.vars'),
        exampleVars: resolve(import.meta.dirname, '../.dev.vars.example'),
      },
    },
    directory,
  }
}

test('local setup prepares only the given store, once, through the given environment', (t) => {
  const setup = isolatedSetupFixture(t)
  const first = prepareDevEnvironment(setup.options)
  assert.equal(first.ok, true, first.reason)
  assert.deepEqual(
    first.actions.filter((action) =>
      /D1|\.dev\.vars|certificates/.test(action),
    ),
    [
      'Generated HTTPS certificates with mkcert.',
      'Created .dev.vars from .dev.vars.example.',
      'Applied local app D1 schema.',
      'Using existing local sandbox D1 schema.',
    ],
  )
  const calls = setup.calls()
  const writes = calls.filter((call) =>
    call.args.some(
      (arg) => arg.startsWith('--sql=') && !arg.startsWith('--sql=select '),
    ),
  )
  assert.ok(writes.length >= 1)
  assert.ok(writes.every((call) => call.args.includes('raw')))
  for (const call of calls) {
    assert.equal(
      call.args[call.args.indexOf('--persist-to') + 1],
      setup.options.persistTo,
    )
    assert.equal(call.registry, setup.options.env.CLOUDFLARE_DEV_REGISTRY_PATH)
    assert.equal(
      call.wranglerRegistry,
      setup.options.env.WRANGLER_REGISTRY_PATH,
    )
    assert.equal(call.logs, setup.options.env.WRANGLER_LOG_PATH)
  }

  writeFileSync(setup.options.paths.vars, 'BETTER_AUTH_SECRET=kept\n')
  const second = prepareDevEnvironment(setup.options)
  assert.equal(second.ok, true, second.reason)
  assert.ok(second.actions.includes('Using existing local app D1 schema.'))
  assert.equal(
    readFileSync(setup.options.paths.vars, 'utf8'),
    'BETTER_AUTH_SECRET=kept\n',
  )
})

test('local setup leaves certificates alone when the caller supplies its own', (t) => {
  const setup = isolatedSetupFixture(t)
  const result = prepareDevEnvironment({
    ...setup.options,
    paths: { ...setup.options.paths, certs: null },
  })
  assert.equal(result.ok, true, result.reason)
  assert.ok(!result.actions.some((action) => /certificate/.test(action)))
  assert.equal(existsSync(setup.options.paths.certs), false)
})

test('required fixtures fail setup with the fixtures recovery when the build fails or leaves one missing', (t) => {
  const setup = isolatedSetupFixture(t)
  for (const [exit, reason] of [
    ['1', /Static-site fixtures not built/],
    // Exits 0 but writes nothing: every fixture is still missing.
    ['0', /Static-site fixtures still missing after the build/],
  ]) {
    process.env.FAKE_FIXTURES_EXIT = exit
    t.after(() => delete process.env.FAKE_FIXTURES_EXIT)
    const result = prepareDevEnvironment({
      ...setup.options,
      requireFixtures: true,
      paths: {
        ...setup.options.paths,
        fixtures: join(setup.directory, `fixtures-${exit}`),
      },
    })
    assert.equal(result.ok, false, exit)
    assert.match(result.reason, reason)
    assert.equal(result.recoveryCommand, 'pnpm fixtures:build')
  }
})

test('running the script directly prints the recovery command', () => {
  // --target is rejected before any certificate, .dev.vars, or D1 work starts,
  // and --persist-to keeps the daily apps/web/.wrangler/state out of reach if
  // that order ever changes.
  const persistTo = mkdtempSync(join(tmpdir(), 'artifactshare-dev-setup-cli-'))
  try {
    const result = spawnSync(
      process.execPath,
      [
        resolve(import.meta.dirname, 'dev-setup.mjs'),
        '--target',
        'nope',
        '--persist-to',
        persistTo,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Unknown --target value: nope/)
    assert.match(result.stderr, /^Run: pnpm dev:setup --target app$/m)
  } finally {
    rmSync(persistTo, { recursive: true, force: true })
  }
})

test('parseCliArgs reads the value that follows each option', () => {
  const parsed = parseCliArgs([
    '--reset',
    '--target',
    'app',
    '--persist-to',
    '/tmp/check',
  ])
  assert.equal(parsed.error, undefined)
  assert.deepEqual(
    { reset: parsed.reset, target: parsed.target, persistTo: parsed.persistTo },
    { reset: true, target: 'app', persistTo: '/tmp/check' },
  )
})

test('persist-to option without a value is rejected', () => {
  const { error } = parseCliArgs(['--persist-to', '--reset'])
  assert.equal(error.ok, false)
  assert.match(error.reason, /--persist-to needs a value/)
  assert.equal(error.recoveryCommand.includes('--reset'), false)
  // The printed command has to answer the option that was actually wrong, and
  // it is shown after `Run:`, so a placeholder like <directory> would be read
  // by the shell as a redirection instead of being pasted back.
  assert.match(error.recoveryCommand, /--persist-to \S+$/)
  assert.equal(/[<>]/.test(error.recoveryCommand), false)
})

test('missingStaticSiteFixtures lists absent fixtures and directories without an index.html', () => {
  const dir = mkdtempSync(join(tmpdir(), 'as-fixtures-'))
  try {
    mkdirSync(join(dir, 'react-spa'))
    writeFileSync(join(dir, 'react-spa', 'index.html'), '<html></html>')
    mkdirSync(join(dir, 'next-export'))
    const names = ['react-spa', 'react-router-prerender', 'next-export']
    assert.deepEqual(missingStaticSiteFixtures(dir, names), [
      'react-router-prerender',
      'next-export',
    ])
    assert.deepEqual(
      missingStaticSiteFixtures(join(dir, 'nowhere'), names),
      names,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('STATIC_SITE_FIXTURE_NAMES match the fixture builder packages', () => {
  // The names are what the build declares it writes. Each one still needs a
  // builder package to build it, and a builder package nobody builds is dead
  // weight, so hold the two lists level in both directions. The build runs
  // every entry, so an empty or file-polluted list would also make every
  // fixture check pass by vacuity.
  const builders = readdirSync(
    join(import.meta.dirname, '../tools/static-site-fixtures/builders'),
    { withFileTypes: true },
  )
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  assert.ok(STATIC_SITE_FIXTURE_NAMES.length >= 3)
  assert.deepEqual(STATIC_SITE_FIXTURE_NAMES, builders)
})

test('prepareFixtures builds only when something is missing and reports build failures', () => {
  const dir = mkdtempSync(join(tmpdir(), 'as-fixtures-'))
  try {
    const names = ['a', 'b']
    const calls = []
    const quiet = { log: () => {} }
    const building = (file, args, options) => {
      calls.push([file, args, options.cwd])
      for (const name of names) {
        mkdirSync(join(dir, name), { recursive: true })
        writeFileSync(join(dir, name, 'index.html'), '<html></html>')
      }
      return { status: 0, stdout: '', stderr: '' }
    }
    assert.deepEqual(
      prepareFixtures({ dir, names, run: building, cwd: '/repo', ...quiet }),
      ['Built static-site fixtures (missing before: a, b).'],
    )
    assert.deepEqual(calls, [['pnpm', ['fixtures:build'], '/repo']])
    assert.deepEqual(
      prepareFixtures({ dir, names, run: building, ...quiet }),
      [],
    )
    assert.equal(calls.length, 1)
    rmSync(join(dir, 'b'), { recursive: true, force: true })
    const failing = () => ({
      status: 1,
      stdout: '',
      stderr:
        'vite build\nError: Cannot find module x\nELIFECYCLE Command failed\n',
    })
    assert.match(
      prepareFixtures({ dir, names, run: failing, ...quiet })[0],
      /not built \(b\): Error: Cannot find module x/u,
    )
    const noop = () => ({ status: 0, stdout: '', stderr: '' })
    assert.match(
      prepareFixtures({ dir, names, run: noop, ...quiet })[0],
      /still missing after the build \(b\)/u,
    )
    const spawnError = () => ({
      error: new Error('spawn pnpm ETIMEDOUT'),
      stdout: 'vite build\n',
      stderr: 'Error: build hung\n',
    })
    assert.match(
      prepareFixtures({ dir, names, run: spawnError, ...quiet })[0],
      /not built \(b\): spawn pnpm ETIMEDOUT: Error: build hung/u,
    )
    // A failed build clears the directory: the report lists what is missing now.
    const wiping = () => {
      rmSync(join(dir, 'a'), { recursive: true, force: true })
      return { status: 1, stdout: '', stderr: 'ERR_PNPM_NO_SCRIPT no script\n' }
    }
    assert.match(
      prepareFixtures({ dir, names, run: wiping, ...quiet })[0],
      /not built \(a, b\): ERR_PNPM_NO_SCRIPT no script/u,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(
    buildErrorLines({
      stdout: '',
      stderr:
        'vite build\nError: Cannot find module x\n ELIFECYCLE  Command failed with exit code 1.\n',
    }),
    'Error: Cannot find module x',
  )
})

test('parseCliArgs reads --no-fixtures', () => {
  assert.equal(parseCliArgs(['node', 'dev-setup.mjs']).fixtures, undefined)
  assert.equal(
    parseCliArgs(['node', 'dev-setup.mjs', '--no-fixtures']).fixtures,
    false,
  )
})

test('application schema remains identical to stored definitions on non-reset setup', () => {
  const schema = readFileSync(
    new URL('../apps/web/db/schema.sql', import.meta.url),
    'utf8',
  )
  const sqlite = new DatabaseSync(':memory:')
  try {
    sqlite.exec(schema)
    const expected = schemaObjectDefinitions(schema)
    const stored = sqlite
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'",
      )
      .all()
    for (const row of stored) {
      assert.equal(
        normalizeDefinition(row.sql),
        normalizeDefinition(expected.get(row.name)),
        row.name,
      )
    }
  } finally {
    sqlite.close()
  }
})

test('local certificate coverage requires the new execution wildcard', () => {
  const directory = mkdtempSync(join(tmpdir(), 'usercontent-cert-test-'))
  try {
    for (const [domain, expected] of [
      ['*.sandbox.localhost', false],
      ['*.usercontent.localhost', true],
    ]) {
      const cert = join(directory, 'cert.pem')
      const result = spawnSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          join(directory, 'key.pem'),
          '-out',
          cert,
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
          '-addext',
          `subjectAltName=DNS:localhost,DNS:*.localhost,DNS:${domain}`,
        ],
        { encoding: 'utf8' },
      )
      assert.equal(result.status, 0, result.stderr)
      assert.equal(
        certificateSupportsDevelopmentHosts(readFileSync(cert)),
        expected,
      )
    }
    assert.equal(
      certificateSupportsDevelopmentHosts('invalid certificate'),
      false,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
