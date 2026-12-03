import { searchTextKey } from '../app/services/search-index/keys'
import {
  normalizeSearchText,
  INDEX_FORMAT_VERSION,
  BM25_WEIGHTS,
  COLUMN_BYTES,
} from '../app/services/search-index/normalize'
import { createHash } from 'node:crypto'
import { describe, expect, test, vi } from 'vitest'
import {
  worker,
  searchProbe,
  sessionCookie,
  seedRuntimeUser,
} from './worker-harness'

describe('Worker integration harness: search index', () => {
  test('CLI search adapter uses the production body index and excludes forbidden matching siblings', async () => {
    await seedRuntimeUser({
      workspaceId: 'ws-search-list',
      userId: 'search-reader',
      email: 'reader@example.test',
      name: 'Reader',
      sessionToken: 'search-session',
    })
    const env = await worker.getEnv()
    const now = new Date().toISOString()
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO artifact_containers(id,workspace_id,kind,name,created_by_id,created_at,updated_at) VALUES('search-project','ws-search-list','project','Project','search-reader',?,?)",
      ).bind(now, now),
      ...['search0001', 'search0002', 'search0003'].map((id, index) =>
        env.DB.prepare(
          "INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at) VALUES(?,'ws-search-list','search-reader','Report','html_page',?,'search-project',?,?,?)",
        ).bind(id, index === 2 ? 'private' : 'workspace', now, now, now),
      ),
    ])
    await searchProbe('ws-search-list').seedDocuments(
      ['search0001', 'search0002', 'search0003'].map((id) => ({
        id,
        title: 'Report',
        chunks: [{ body: 'bodyneedle appears only in the document body' }],
        activityAt: now,
      })),
    )
    // The probe writes the document snapshot directly with no source upload to
    // dispatch. Retire only this fixture's setup work before testing exact counts.
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM search_index_changes WHERE workspace_id='ws-search-list'",
      ),
      env.DB.prepare(
        "DELETE FROM search_index_policy_changes WHERE workspace_id='ws-search-list'",
      ),
      env.DB.prepare(
        "DELETE FROM search_index_ready WHERE workspace_id='ws-search-list'",
      ),
    ])
    const response = await worker.fetch('/__test/search-index', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'listSearch',
        workspace: 'ws-search-list',
      }),
    })
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toMatchObject({
      kind: 'ok',
      data: {
        artifacts: [
          {
            excerpt: expect.stringContaining('bodyneedle'),
            group_size: 2,
            group_size_relation: 'eq',
          },
        ],
        total: { value: 1, relation: 'eq' },
      },
    })
    expect(JSON.stringify(result)).not.toContain('search0003')
  })

  test('an upload from another workspace into a project is refused and indexes nothing', async () => {
    const poster = {
      workspaceId: 'ws-poster',
      userId: 'poster-user',
      email: 'poster@example.test',
      name: 'Poster',
      sessionToken: 'poster-session',
    }
    const owner = {
      workspaceId: 'ws-project',
      userId: 'project-user',
      email: 'project@example.test',
      name: 'Project',
      sessionToken: 'project-session',
    }
    await seedRuntimeUser(poster)
    await seedRuntimeUser(owner)
    const env = await worker.getEnv()
    const now = new Date().toISOString()
    await env.DB.batch([
      env.DB.prepare("UPDATE workspaces SET plan='plus' WHERE id='ws-project'"),
      env.DB.prepare(
        "INSERT INTO artifact_containers (id,workspace_id,kind,created_by_id,name,created_at,updated_at) VALUES ('external-project','ws-project','project','project-user','Project',?,?)",
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO project_share_defaults (id,project_container_id,email,role,created_at,updated_at) VALUES ('external-grant','external-project','poster@example.test','contributor',?,?)",
      ).bind(now, now),
    ])
    const boundary = 'external-posting'
    const form = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="external.html"',
      'Content-Type: text/html',
      '',
      '<p>externalindexedbody</p>',
      `--${boundary}`,
      'Content-Disposition: form-data; name="container_id"',
      '',
      'external-project',
      `--${boundary}`,
      'Content-Disposition: form-data; name="visibility"',
      '',
      'private',
      `--${boundary}--`,
      '',
    ].join('\r\n')
    const response = await worker.fetch('/api/shareables/uploads', {
      method: 'POST',
      headers: {
        Cookie: sessionCookie(poster.sessionToken),
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: form,
    })
    expect(response.status, await response.clone().text()).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'invalid-container' },
    })
    const destination = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      { name: 'ws-project:0@apac-ne' },
    )
    expect(
      await destination.exec(
        "SELECT name FROM sqlite_master WHERE name='active'",
      ),
    ).toEqual([])
  })

  test.each(['registry', 'idle'] as const)(
    'workspace search preserves a signal received during the %s await',
    async (point) => {
      const owner = {
        workspaceId: 'ws-signal',
        userId: 'signal-user',
        email: 'signal@example.test',
        name: 'Signal',
        sessionToken: 'signal-session',
      }
      await seedRuntimeUser(owner)
      const env = await worker.getEnv()
      const stub = searchProbe('ws-signal')
      await stub.sync('ws-signal')
      expect(await stub.nextAlarm()).toBeNull()
      await stub.pause(point)
      const running = stub.resume()
      try {
        await vi.waitFor(
          async () => expect(await stub.reached(point)).toBe(true),
          { timeout: 5000, interval: 20 },
        )
        const now = new Date().toISOString()
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO artifact_containers (id,workspace_id,kind,owner_user_id,created_by_id,name,created_at,updated_at) VALUES ('signal-inbox','ws-signal','inbox','signal-user','signal-user','Inbox',?,?)",
          ).bind(now, now),
          env.DB.prepare(
            "INSERT INTO shareables (id,workspace_id,owner_user_id,name,description,container_id,artifact_kind,visibility,current_version_id,created_at,updated_at) VALUES ('signal-file','ws-signal','signal-user','Signal','signalbody','signal-inbox','pdf','private','signal-version',?,?)",
          ).bind(now, now),
          env.DB.prepare(
            "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES ('signal-version','signal-file','pdf','published','/file.pdf','artifacts/signal',1,'sha','signal-user',?)",
          ).bind(now),
        ])
        await stub.sync('ws-signal')
      } finally {
        await stub.release(point)
        await running
      }
      expect(await stub.nextAlarm()).toBeLessThan(Date.now() + 60_000)
      const index = await worker.getDurableObjectStorage(
        'WORKSPACE_SEARCH_INDEX',
        { name: 'ws-signal:0@apac-ne' },
      )
      await vi.waitFor(
        async () => {
          expect(
            await index.exec(
              "SELECT c.version FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'signalbody'",
            ),
          ).toEqual([{ version: 'signal-version' }])
        },
        { timeout: 55_000, interval: 100 },
      )
    },
    60_000,
  )

  test.each(['delete', 'move'] as const)(
    'workspace search does not resurrect text after %s during an R2 write and retries failed cleanup after eviction',
    async (operation) => {
      const owner = {
        workspaceId: 'ws-race',
        userId: 'race-user',
        email: 'race@example.test',
        name: 'Race',
        sessionToken: 'race-session',
      }
      const destination = {
        workspaceId: 'ws-race-destination',
        userId: 'destination-user',
        email: 'destination@example.test',
        name: 'Destination',
        sessionToken: 'destination-session',
      }
      await seedRuntimeUser(owner)
      await seedRuntimeUser(destination)
      const env = await worker.getEnv()
      const now = new Date().toISOString()
      await env.DB.prepare(
        "INSERT INTO artifact_containers (id,workspace_id,kind,owner_user_id,created_by_id,name,created_at,updated_at) VALUES ('race-inbox','ws-race','inbox','race-user','race-user','Inbox',?,?)",
      )
        .bind(now, now)
        .run()
      for (const id of ['changing', 'healthy']) {
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO shareables (id,workspace_id,owner_user_id,name,container_id,artifact_kind,visibility,current_version_id,created_at,updated_at) VALUES (?,'ws-race','race-user',?,'race-inbox','html_page','private',?,?,?)",
          ).bind(id, id, `v-${id}`, now, now),
          env.DB.prepare(
            "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES (?,?,'html_page','published','/index.html',?,100,'sha','race-user',?)",
          ).bind(`v-${id}`, id, `artifacts/race/${id}`, now),
        ])
        await env.BUCKET.put(`artifacts/race/${id}`, `<p>${id}control</p>`)
      }
      const stub = searchProbe('ws-race')
      await stub.sync('ws-race')
      const index = await worker.getDurableObjectStorage(
        'WORKSPACE_SEARCH_INDEX',
        { name: 'ws-race:0@apac-ne' },
      )
      expect(await index.exec('SELECT count(*) AS count FROM active')).toEqual([
        { count: 2 },
      ])
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES ('race-next','changing','html_page','published','/index.html','artifacts/race/next',100,'next','race-user',?)",
        ).bind(now),
        env.DB.prepare(
          "UPDATE shareables SET current_version_id='race-next' WHERE id='changing'",
        ),
      ])
      await env.BUCKET.put('artifacts/race/next', '<p>interruptedbody</p>')
      // Force more than one cleanup page, including superseded and abandoned keys.
      for (let i = 0; i < 105; i++)
        await env.BUCKET.put(
          `search-text/@apac-ne/ws-race/changing/abandoned-${i}/index.html`,
          'staged',
        )
      await stub.pause('put')
      const running = stub.attemptSync('ws-race')
      let removedAt = 0
      try {
        await vi.waitFor(
          async () => expect(await stub.reached('put')).toBe(true),
          { timeout: 5000, interval: 20 },
        )
        expect(
          await index.exec(
            "SELECT DISTINCT version FROM serving_chunks WHERE shareable='changing'",
          ),
        ).toEqual([{ version: 'v-changing' }])
        removedAt = Date.now()
        if (operation === 'delete')
          await env.DB.prepare(
            "DELETE FROM shareables WHERE id='changing'",
          ).run()
        else
          await env.DB.prepare(
            "UPDATE shareables SET workspace_id='ws-race-destination' WHERE id='changing'",
          ).run()
        // Keep the failed prefix durable until the explicit eviction below.
        await stub.fail('cleanup', 1)
      } finally {
        await stub.release('put')
        await running
      }
      expect(await running).toEqual({ error: 'injected_cleanup_failure' })
      expect(
        await index.exec("SELECT id FROM cleanup WHERE id='changing'"),
      ).toEqual([{ id: 'changing' }])
      expect(
        await index.exec(
          "SELECT * FROM serving_chunks WHERE shareable='changing'",
        ),
      ).toEqual([])
      expect(
        await index.exec("SELECT cursor FROM cleanup WHERE id='changing'"),
      ).toEqual([{ cursor: expect.any(String) }])
      await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', {
        name: 'ws-race:0@apac-ne',
      })
      const recoveredAt = removedAt + 23 * 60 * 60_000
      await stub.resumeAt(recoveredAt)
      await vi.waitFor(
        async () => {
          expect(
            await index.exec(
              "SELECT * FROM documents WHERE shareable='changing'",
            ),
          ).toEqual([])
          let cursor: string | undefined
          const keys: string[] = []
          do {
            const page = await env.BUCKET.list({
              prefix: 'search-text/@apac-ne/ws-race/changing/',
              limit: 25,
              cursor,
            })
            keys.push(
              ...page.objects.map((object: { key: string }) => object.key),
            )
            cursor = page.truncated ? page.cursor : undefined
          } while (cursor)
          expect(keys).toEqual([])
        },
        { timeout: 5000, interval: 50 },
      )
      expect(recoveredAt - removedAt).toBeLessThan(24 * 60 * 60_000)
      expect(
        await index.exec(
          "SELECT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'healthycontrol'",
        ),
      ).toEqual([{ shareable: 'healthy' }])
      expect(await env.BUCKET.head('artifacts/race/next')).not.toBeNull()
      expect(await env.BUCKET.head('artifacts/race/changing')).not.toBeNull()
      if (operation === 'move') {
        await env.WORKSPACE_SEARCH_INDEX.getByName(
          'ws-race-destination:0@apac-ne',
        ).sync('ws-race-destination')
        const moved = await worker.getDurableObjectStorage(
          'WORKSPACE_SEARCH_INDEX',
          { name: 'ws-race-destination:0@apac-ne' },
        )
        expect(
          await moved.exec(
            "SELECT c.version FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'interruptedbody'",
          ),
        ).toEqual([{ version: 'race-next' }])
        expect(
          await env.BUCKET.head(
            await searchTextKey(
              'ws-race-destination',
              'changing',
              'race-next',
              '/index.html',
            ),
          ),
        ).not.toBeNull()
      }
    },
    60_000,
  )

  test('an index object not named as its workspace index only deletes its storage', async () => {
    const env = await worker.getEnv()
    const workspace = 'ws-leftover'
    const named = async (action: string, name: string) => {
      const response = await worker.fetch('/__test/search-index', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace, action, name }),
      })
      expect(response.status, await response.clone().text()).toBe(200)
      return response.json()
    }
    const tables = (name: string) =>
      worker
        .getDurableObjectStorage('WORKSPACE_SEARCH_INDEX', { name })
        .then((storage) =>
          storage.exec(
            "SELECT name FROM sqlite_master WHERE type='table' AND name!='__miniflare_do_name'",
          ),
        )
    // The workspace index's text must survive a leftover running.
    await env.BUCKET.put(`search-text/@apac-ne/${workspace}/file/x`, 'current')
    const seed = async (name: string, recorded: boolean) => {
      const storage = await worker.getDurableObjectStorage(
        'WORKSPACE_SEARCH_INDEX',
        { name },
      )
      await storage.exec(
        "CREATE TABLE state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), workspace TEXT NOT NULL, cursor TEXT NOT NULL DEFAULT '', sweep TEXT NOT NULL DEFAULT '', recent_time TEXT NOT NULL DEFAULT '', recent_id TEXT NOT NULL DEFAULT '', dirty INTEGER NOT NULL DEFAULT 1)",
      )
      if (recorded)
        await storage.exec(
          'INSERT INTO state(singleton,workspace) VALUES(1,?)',
          workspace,
        )
      // A new instance starts from that storage, as a deployed one would.
      await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', { name })
    }
    // A leftover deletes its storage when it runs, and when it is asked to
    // sync, which it refuses.
    for (const [name, trigger, recorded] of [
      [`${workspace}:0`, 'resumeNamed', true],
      [`${workspace}:0@weur`, 'syncNamed', true],
      // Tables without a recorded workspace, as a read created them before
      // storage waited for the first sync.
      [`${workspace}:0@apac`, 'syncNamed', false],
      [`${workspace}:0@apac-se`, 'resumeNamed', false],
    ] as const) {
      await seed(name, recorded)
      await named(trigger, name)
      expect(await tables(name)).toEqual([])
      expect(await named('syncNamed', name)).toBe('search_partition_mismatch')
      expect(await tables(name)).toEqual([])
    }
    expect(
      (await env.BUCKET.list({ prefix: `search-text/@apac-ne/${workspace}/` }))
        .objects.length,
    ).toBe(1)
    // The workspace's own index with tables but no recorded workspace starts
    // over on its sync: the old tables are deleted and created again.
    await seed(`${workspace}:0@apac-ne`, false)
    const own = await worker.getDurableObjectStorage('WORKSPACE_SEARCH_INDEX', {
      name: `${workspace}:0@apac-ne`,
    })
    await own.exec('CREATE TABLE stale_marker (id INTEGER)')
    await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', {
      name: `${workspace}:0@apac-ne`,
    })
    expect(await named('syncNamed', `${workspace}:0@apac-ne`)).toBe('ok')
    expect(
      await own.exec(
        "SELECT name FROM sqlite_master WHERE name='stale_marker'",
      ),
    ).toEqual([])
    // A sync misrouted to a real index is refused and deletes nothing.
    const response = await worker.fetch('/__test/search-index', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace: 'ws-other',
        action: 'syncNamed',
        name: `${workspace}:0@apac-ne`,
      }),
    })
    expect(await response.json()).toBe('search_partition_mismatch')
    expect(
      await (
        await worker.getDurableObjectStorage('WORKSPACE_SEARCH_INDEX', {
          name: `${workspace}:0@apac-ne`,
        })
      ).exec('SELECT workspace FROM state'),
    ).toEqual([{ workspace }])
  }, 60_000)

  test('an index drops the failure counts and readiness record of earlier versions', async () => {
    const name = 'ws-columns:0@apac-ne'
    const storage = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      { name },
    )
    await storage.exec(
      "CREATE TABLE state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), workspace TEXT NOT NULL, cursor TEXT NOT NULL DEFAULT '', sweep TEXT NOT NULL DEFAULT '', recent_time TEXT NOT NULL DEFAULT '', recent_id TEXT NOT NULL DEFAULT '', dirty INTEGER NOT NULL DEFAULT 1)",
    )
    await storage.exec(
      'CREATE TABLE pending (id TEXT PRIMARY KEY, attempted INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, failed_at INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, first_failed_at INTEGER NOT NULL DEFAULT 0)',
    )
    await storage.exec(
      'CREATE TABLE placement (singleton INTEGER PRIMARY KEY CHECK(singleton=1), ready_at TEXT NOT NULL)',
    )
    await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', { name })
    await searchProbe('ws-columns').nextAlarm()
    expect(
      (await storage.exec('PRAGMA table_info(pending)')).map(
        (column: { name: string }) => column.name,
      ),
    ).toEqual([
      'id',
      'attempted',
      'retry_at',
      'policy_dirty',
      'failed_count',
      'failing_since',
      'given_up',
    ])
    expect(
      await storage.exec(
        "SELECT name FROM sqlite_master WHERE name='placement'",
      ),
    ).toEqual([])
  }, 60_000)

  test('a file that keeps failing does not keep its index busy', async () => {
    const owner = {
      workspaceId: 'ws-backoff',
      userId: 'user-backoff',
      email: 'backoff@example.test',
      name: 'Backoff',
      sessionToken: 'backoff-session',
    }
    await seedRuntimeUser(owner)
    const env = await worker.getEnv()
    const now = '2026-07-30T00:00:00.000Z'
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO artifact_containers (id,workspace_id,kind,owner_user_id,created_by_id,name,created_at,updated_at) VALUES ('backoff-inbox',?,'inbox',?,?,'Inbox',?,?)",
      ).bind(owner.workspaceId, owner.userId, owner.userId, now, now),
      env.DB.prepare(
        "INSERT INTO shareables (id,workspace_id,owner_user_id,name,container_id,artifact_kind,visibility,current_version_id,created_at,updated_at) VALUES ('backoff-missing',?,?,'Missing','backoff-inbox','html_page','private','v-backoff-missing',?,?)",
      ).bind(owner.workspaceId, owner.userId, now, now),
      env.DB.prepare(
        "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES ('v-backoff-missing','backoff-missing','html_page','published','/index.html','artifacts/backoff/missing',100,'sha',?,?)",
      ).bind(owner.userId, now),
      env.DB.prepare(
        "INSERT INTO shareables (id,workspace_id,owner_user_id,name,container_id,artifact_kind,visibility,current_version_id,created_at,updated_at) VALUES ('backoff-healthy',?,?,'Healthy','backoff-inbox','html_page','private','v-backoff-healthy',?,?)",
      ).bind(owner.workspaceId, owner.userId, now, now),
      env.DB.prepare(
        "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES ('v-backoff-healthy','backoff-healthy','html_page','published','/index.html','artifacts/backoff/healthy',100,'healthy-sha',?,?)",
      ).bind(owner.userId, now),
      env.DB.prepare(
        'INSERT INTO search_index_workspace_rebuilds(workspace_id,target,completed) VALUES (?,?,0) ON CONFLICT(workspace_id) DO UPDATE SET target=excluded.target,completed=0',
      ).bind(owner.workspaceId, INDEX_FORMAT_VERSION),
    ])
    await env.BUCKET.put('artifacts/backoff/healthy', '<p>knownmarker</p>')
    // The missing file's source object never exists, so extraction fails.
    await worker.scheduled({ cron: '*/5 * * * *' })
    const probe = searchProbe(owner.workspaceId)
    const retryAt = await probe.nextAlarm()
    expect(retryAt).toEqual(expect.any(Number))
    expect(retryAt!).toBeGreaterThan(Date.now() + 60_000)
    const storage = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      {
        name: `${owner.workspaceId}:0@apac-ne`,
      },
    )
    expect(await storage.exec('SELECT id,policy_dirty FROM pending')).toEqual([
      { id: 'backoff-missing', policy_dirty: 0 },
    ])
    expect(
      await storage.exec('SELECT target, scanned, swept FROM rebuild'),
    ).toEqual([{ target: INDEX_FORMAT_VERSION, scanned: 1, swept: 1 }])
    const obligation = await env.DB.prepare(
      'SELECT completed FROM search_index_workspace_rebuilds WHERE workspace_id=?',
    )
      .bind(owner.workspaceId)
      .first()
    expect(obligation).toEqual({ completed: 0 })
    const search = await worker.fetch(
      '/api/search?q=knownmarker+totallyabsentword',
      {
        headers: { Cookie: sessionCookie(owner.sessionToken) },
      },
    )
    expect(search.status, await search.clone().text()).toBe(200)
    expect(await search.json()).toMatchObject({
      tier: 'any',
      total: { relation: 'eq', value: 1 },
      items: [{ id: 'backoff-healthy', groupSizeRelation: 'eq' }],
    })
    // Cron can find this workspace but honors the saved retry deadline.
    await env.BUCKET.put('artifacts/backoff/missing', '<p>backoffneedle</p>')
    await worker.scheduled({ cron: '*/5 * * * *' })
    expect(await probe.nextAlarm()).toBe(retryAt)
    expect((await probe.search({ query: 'backoffneedle' })).items).toEqual([])
    await probe.resumeAt(retryAt!)
    expect(
      (await probe.search({ query: 'backoffneedle' })).items.map(
        (row) => row.id,
      ),
    ).toEqual(['backoff-missing'])
  }, 60_000)

  test('an idle index drains durable changes and keeps no periodic alarm', async () => {
    const owner = {
      workspaceId: 'ws-idle',
      userId: 'user-idle',
      email: 'idle@example.test',
      name: 'Idle',
      sessionToken: 'idle-session',
    }
    await seedRuntimeUser(owner)
    const env = await worker.getEnv()
    // Old timestamps do not affect durable feed discovery.
    const now = new Date(Date.now() - 60 * 60_000).toISOString()
    await env.DB.prepare(
      "INSERT INTO artifact_containers (id,workspace_id,kind,owner_user_id,created_by_id,name,created_at,updated_at) VALUES ('idle-inbox',?,'inbox',?,?,'Inbox',?,?)",
    )
      .bind(owner.workspaceId, owner.userId, owner.userId, now, now)
      .run()
    // More rows than one pass step, so the first pass takes several steps.
    for (let n = 0; n < 60; n++) {
      const id = `idle-${String(n).padStart(2, '0')}`
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO shareables (id,workspace_id,owner_user_id,name,container_id,artifact_kind,visibility,current_version_id,created_at,updated_at) VALUES (?,?,?,?,'idle-inbox','pdf','private',?,?,?)",
        ).bind(id, owner.workspaceId, owner.userId, id, `v-${id}`, now, now),
        env.DB.prepare(
          "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES (?,?,'pdf','published','/file.pdf',?,1,'sha',?,?)",
        ).bind(`v-${id}`, id, `artifacts/idle/${id}`, owner.userId, now),
      ])
    }
    const probe = searchProbe(owner.workspaceId)
    await probe.sync()
    for (let step = 0; step < 50; step++) {
      if ((await probe.nextAlarm()) === null) break
      await probe.resume()
    }
    const index = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      { name: 'ws-idle:0@apac-ne' },
    )
    expect(await index.exec('SELECT count(*) AS count FROM active')).toEqual([
      { count: 60 },
    ])
    // Settled work has no recurring alarm.
    expect(await probe.nextAlarm()).toBeNull()
    // A notification with nothing changed neither restarts a full pass nor
    // keeps the index awake.
    const before = await probe.queryState()
    await probe.sync()
    // Only notification bookkeeping and alarm handoff write to idle storage.
    expect(
      (await probe.queryState()).changes - before.changes,
    ).toBeLessThanOrEqual(6)
    expect(
      await index.exec('SELECT cursor, sweep, recent_time FROM state'),
    ).toEqual([{ cursor: '', sweep: '', recent_time: '' }])
    expect(await probe.nextAlarm()).toBeNull()
    // The next notification drains the durable change.
    await env.DB.prepare(
      "UPDATE shareables SET description='idlechangedneedle',updated_at=? WHERE id='idle-42'",
    )
      .bind(new Date().toISOString())
      .run()
    await probe.sync()
    expect(
      (await probe.search({ query: 'idlechangedneedle' })).items.map(
        (row) => row.id,
      ),
    ).toEqual(['idle-42'])
    const settle = async () => {
      for (let step = 0; step < 50; step++) {
        if ((await probe.nextAlarm()) === null) return
        await probe.resume()
      }
      throw new Error('the index did not settle')
    }
    // A change arriving while a batch is pending remains durable even when
    // its timestamp is older than the writes already read.
    const later = Date.now()
    for (let n = 0; n < 55; n++)
      await env.DB.prepare(
        'UPDATE shareables SET description=?,updated_at=? WHERE id=?',
      )
        .bind(
          `bulk${n}`,
          new Date(later + n).toISOString(),
          `idle-${String(n).padStart(2, '0')}`,
        )
        .run()
    await probe.sync()
    expect(
      (await index.exec('SELECT count(*) AS n FROM pending'))[0].n,
    ).toBeGreaterThan(0)
    await env.DB.prepare(
      "UPDATE shareables SET description='latecommitneedle',updated_at=? WHERE id='idle-58'",
    )
      .bind(new Date(later - 1000).toISOString())
      .run()
    await probe.sync()
    // Delayed continuations still find the change without a timestamp overlap.
    for (let step = 1; step <= 6; step++)
      await probe.resumeAt(Date.now() + step * 10 * 60_000)
    expect(
      (await probe.search({ query: 'latecommitneedle' })).items.map(
        (row) => row.id,
      ),
    ).toEqual(['idle-58'])
    // An explicit rebuild resumes a prior-format checkpoint from the beginning.
    await index.exec(
      "INSERT OR REPLACE INTO rebuild(singleton,target,cursor) VALUES(1,0,'idle-20')",
    )
    await env.DB.prepare(
      "INSERT INTO search_index_workspace_rebuilds(workspace_id,target,completed) VALUES('ws-idle',?,0) ON CONFLICT(workspace_id) DO UPDATE SET completed=0",
    )
      .bind(INDEX_FORMAT_VERSION)
      .run()
    await index.exec('UPDATE active SET format=0')
    await probe.resume()
    await settle()
    expect(
      await index.exec(
        'SELECT count(*) AS count FROM active WHERE format=?',
        INDEX_FORMAT_VERSION,
      ),
    ).toEqual([{ count: 60 }])
    // Between sweeps, files whose objects wait on a staged replacement do
    // not hold back other cleanup.
    for (let n = 0; n < 5; n++) {
      const id = `idle-0${n}`
      await index.exec(
        "INSERT INTO staging(id,generation,fingerprint,format) VALUES(?,'held','held',0)",
        id,
      )
      await index.exec(
        'INSERT INTO intentions(key,shareable) VALUES(?,?)',
        `held/${id}`,
        id,
      )
    }
    await index.exec("INSERT INTO reclaims(id) VALUES('idle-59')")
    await probe.sync()
    expect(await index.exec('SELECT * FROM reclaims')).toEqual([])
  }, 60_000)

  test('workspace search extracts all page kinds, isolates scripts and serves only complete generations', async () => {
    const owner = {
      workspaceId: 'ws-search',
      userId: 'user-search',
      email: 'search@example.test',
      name: 'Search',
      sessionToken: 'search-session',
    }
    await seedRuntimeUser(owner)
    const env = await worker.getEnv()
    const now = '2026-07-30T00:00:00.000Z'
    await env.DB.prepare(
      "INSERT INTO artifact_containers (id,workspace_id,kind,owner_user_id,created_by_id,name,created_at,updated_at) VALUES ('search-inbox',?,'inbox',?,?,'Inbox',?,?)",
    )
      .bind(owner.workspaceId, owner.userId, owner.userId, now, now)
      .run()
    const fixtures = [
      {
        id: 'html',
        kind: 'html_page',
        path: '/index.html',
        title: 'rankingneedle',
        body:
          '<head><title>excludedhead</title><script>const x="日本語台本"</script></head><body><p>visible &amp; &#x65e5;本</p><img alt="imagealternative"><input placeholder="inputhint"><div aria-label="arialabel" title="attribute">node<span>boundary</span></div>beforeexclude<style>hiddenmiddle</style>afterexclude<svg/><svg><text title="excludedattribute">excludedsvg</text></svg><style>excludedstyle</style><noscript>excludednoscript</noscript><canvas>excludedcanvas</canvas>' +
          '<script>' +
          '('.repeat(20_000) +
          '"日本語深層"' +
          ')'.repeat(20_000) +
          '</script><script type=" Application/JSON ; charset=utf-8 ">{"props":{"label":"日本語jsonneedle"}}</script><script type="text/template">日本語templateneedle English</script><script type="module">export const label="日本語moduleneedle";</script></body>',
      },
      {
        id: 'markdown',
        kind: 'markdown_page',
        path: '/note.txt',
        title: 'Markdown',
        body: '# Heading\n\n**rankingneedle** [label](https://example.test) ![alternative](image.png)\n\n`codecontent`',
      },
      {
        id: 'pdf',
        kind: 'pdf',
        path: '/document.pdf',
        title: 'PDF',
        body: 'unparsedbytes',
      },
      {
        id: 'video',
        kind: 'video',
        path: '/movie.mp4',
        title: 'Video',
        body: 'unparsedbytes',
      },
      {
        id: 'site',
        kind: 'static_site',
        path: '/index.md',
        title: 'Site',
        body: '# Main markdown',
      },
    ]
    for (const fixture of fixtures) {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO shareables (id,workspace_id,owner_user_id,name,description,container_id,artifact_kind,visibility,current_version_id,created_at,updated_at) VALUES (?,?,?,?,'descriptiononly','search-inbox',?,'private',?,?,?)",
        ).bind(
          fixture.id,
          owner.workspaceId,
          owner.userId,
          fixture.title,
          fixture.kind,
          `v-${fixture.id}`,
          now,
          now,
        ),
        env.DB.prepare(
          "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES (?,?,?,'published',?,?,100,'sha',?,?)",
        ).bind(
          `v-${fixture.id}`,
          fixture.id,
          fixture.kind,
          fixture.path,
          `artifacts/search/${fixture.id}`,
          owner.userId,
          now,
        ),
      ])
      await env.BUCKET.put(`artifacts/search/${fixture.id}`, fixture.body)
    }
    const longPath = '/' + '日'.repeat(120) + '.html'
    for (const [path, body] of [
      [longPath, '<p>longpathneedle</p>'],
      [
        '/lexer.js',
        [
          'function f() {} /"/.test(value); const label = "宣言後";',
          'function g() {} /"偽陽性"/.test(value); const label2 = "正例";',
          'const ratio = count++ / 2; const label3 = "増分後";',
          'if (enabled) /"/.test(value); const label4 = "条件後";',
        ].join('\n'),
      ],
      ['/secondary.markdown', '# Secondary markdown'],
      [
        '/other.html',
        '<p>Other HTML</p><p>&#26085本 &#x65e5本 &nbsp space &notit; &bogus; &#0; &#x80;</p><img alt="&nbsp space &notit; &amp=keep &#26085本"><script>const x="日本語ページ"</script>',
      ],
      ['/local.js', 'const x="日本語外部 rankingneedle"'],
      ['/local.json', '{"a":["日本語構造"]}'],
      ['/broken.json', '{broken'],
      [
        '/deep.json',
        '['.repeat(10_000) + '"日本語deepjsonneedle"' + ']'.repeat(10_000),
      ],
    ]) {
      const key = `artifacts/search/site${path}`
      await env.BUCKET.put(key, body)
      await env.DB.prepare(
        "INSERT INTO version_files (id,version_id,path,r2_key,mime_type,size_bytes,sha256,created_at) VALUES (?,'v-site',?,?,'text/plain',100,'sha',?)",
      )
        .bind(path, path, key, now)
        .run()
    }
    await expect(
      worker.scheduled({ cron: '*/5 * * * *' }),
    ).resolves.toMatchObject({ outcome: 'ok' })
    const index = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      { name: 'ws-search:0@apac-ne' },
    )
    expect(await index.exec('SELECT count(*) AS count FROM active')).toEqual([
      { count: 5 },
    ])
    expect(
      await index.exec(
        "SELECT path FROM documents d JOIN active a ON a.generation=d.generation WHERE d.shareable='site' ORDER BY path",
      ),
    ).toEqual([
      { path: '/index.md' },
      { path: '/other.html' },
      { path: '/secondary.markdown' },
      { path: longPath },
    ])
    const longKey = await searchTextKey('ws-search', 'site', 'v-site', longPath)
    expect(new TextEncoder().encode(longKey).byteLength).toBeLessThan(1024)
    expect(await (await env.BUCKET.get(longKey))!.json()).toMatchObject({
      body: 'longpathneedle',
    })
    expect(
      await index.exec(
        'SELECT DISTINCT c.path FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH ?',
        'longpathneedle',
      ),
    ).toEqual([{ path: longPath }])
    const html = await env.BUCKET.get(
      await searchTextKey('ws-search', 'html', 'v-html', '/index.html'),
    )
    expect(await html!.json()).toEqual({
      format: INDEX_FORMAT_VERSION,
      body: 'visible & 日本 imagealternative inputhint attribute arialabel node boundary beforeexclude afterexclude',
      script:
        '日本語台本  日本語jsonneedle 日本語templateneedle 日本語moduleneedle',
    })
    // An unusable optional script must not prevent the page body from serving.
    expect(
      await index.exec(
        "SELECT DISTINCT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'body : visible'",
      ),
    ).toEqual([{ shareable: 'html' }])
    for (const [needle, shareable] of [
      ['jsonneedle', 'html'],
      ['templateneedle', 'html'],
      ['moduleneedle', 'html'],
      ['deepjsonneedle', 'site'],
    ]) {
      expect(
        await index.exec(
          'SELECT DISTINCT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH ?',
          `script : ${needle}`,
        ),
      ).toEqual([{ shareable }])
      expect(
        await index.exec(
          'SELECT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH ?',
          `body : ${needle}`,
        ),
      ).toEqual([])
    }
    const md = await env.BUCKET.get(
      await searchTextKey('ws-search', 'markdown', 'v-markdown', '/note.txt'),
    )
    expect(await md!.json()).toMatchObject({
      body: expect.stringContaining(
        'Heading rankingneedle label alternative codecontent',
      ),
    })
    expect(
      await (await env.BUCKET.get(
        await searchTextKey('ws-search', 'site', 'v-site', '/other.html'),
      ))!.json(),
    ).toEqual({
      format: INDEX_FORMAT_VERSION,
      body: 'Other HTML 日本 日本 space ¬it; &bogus; � € space &notit; &amp=keep 日本',
      script: '日本語ページ',
    })
    expect(
      await (await env.BUCKET.get(
        await searchTextKey(
          'ws-search',
          'site',
          'v-site',
          '/secondary.markdown',
        ),
      ))!.json(),
    ).toMatchObject({ body: 'Secondary markdown' })
    const site = await env.BUCKET.get(
      await searchTextKey('ws-search', 'site', 'v-site', '/index.md'),
    )
    const sitePayload = await site!.json<{ body: string; script: string }>()
    expect(sitePayload).toMatchObject({
      body: 'Main markdown',
      script: expect.stringContaining('日本語外部 rankingneedle 日本語構造'),
    })
    for (const literal of ['宣言後', '正例', '増分後', '条件後'])
      expect(sitePayload.script).toContain(literal)
    expect(sitePayload.script).not.toContain('偽陽性')
    for (const id of ['pdf', 'video']) {
      const file = fixtures.find((fixture) => fixture.id === id)!
      const object = await env.BUCKET.get(
        await searchTextKey('ws-search', id, `v-${id}`, file.path),
      )
      expect(await object!.json()).toEqual({
        format: INDEX_FORMAT_VERSION,
        body: 'descriptiononly',
        script: '',
      })
    }
    const ranked = await index.exec(
      'SELECT c.shareable, bm25(search,?,?,?) AS rank FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH ? ORDER BY rank',
      ...BM25_WEIGHTS,
      'rankingneedle',
    )
    expect(ranked.map((row) => row.shareable)).toEqual([
      'html',
      'markdown',
      'site',
    ])
    const extractionProbe = searchProbe('ws-search')
    const lists = await extractionProbe.listCount()
    expect(lists).toBeGreaterThan(0) // Activation still cleans abandoned versions.
    const before = await index.exec('SELECT * FROM active ORDER BY id')
    const original = await env.BUCKET.head(
      await searchTextKey('ws-search', 'html', 'v-html', '/index.html'),
    )
    await expect(
      worker.scheduled({ cron: '*/5 * * * *' }),
    ).resolves.toMatchObject({ outcome: 'ok' })
    await extractionProbe.sync()
    await extractionProbe.resume() // Finish the full five-row sweep, then repeat it.
    await extractionProbe.sync()
    expect(await extractionProbe.listCount()).toBe(lists)
    expect(await index.exec('SELECT * FROM active ORDER BY id')).toEqual(before)
    expect(
      (await env.BUCKET.head(
        await searchTextKey('ws-search', 'html', 'v-html', '/index.html'),
      ))!.version,
    ).toBe(original!.version)
    const patch = await worker.fetch('/api/shareables/html', {
      method: 'PATCH',
      headers: {
        Cookie: sessionCookie(owner.sessionToken),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ titleOverride: 'Renamed title' }),
    })
    expect(patch.status, await patch.clone().text()).toBe(200)
    await vi.waitFor(
      async () =>
        expect(
          await index.exec(
            "SELECT normalized_title FROM documents d JOIN active a ON a.generation=d.generation WHERE d.shareable='html'",
          ),
        ).toEqual([{ normalized_title: 'renamed title' }]),
      { timeout: 55_000, interval: 100 },
    )
    await env.DB.prepare(
      "INSERT INTO artifact_containers (id,workspace_id,kind,created_by_id,name,created_at,updated_at) VALUES ('search-project','ws-search','project','user-search','Search project',?,?)",
    )
      .bind(now, now)
      .run()
    const move = await worker.fetch('/api/cli/shareables/html/move', {
      method: 'POST',
      headers: {
        Cookie: sessionCookie(owner.sessionToken),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ destination: { project_id: 'search-project' } }),
    })
    expect(move.status, await move.clone().text()).toBe(200)
    await vi.waitFor(
      async () =>
        expect(
          await index.exec(
            "SELECT container FROM documents d JOIN active a ON a.generation=d.generation WHERE d.shareable='html'",
          ),
        ).toEqual([{ container: 'search-project' }]),
      { timeout: 55_000, interval: 100 },
    )
    const edit = await worker.fetch('/api/cli/shareables/html/edit', {
      method: 'POST',
      headers: {
        Cookie: sessionCookie(owner.sessionToken),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Edited title' }),
    })
    expect(edit.status, await edit.clone().text()).toBe(200)
    await vi.waitFor(
      async () =>
        expect(
          await index.exec(
            "SELECT normalized_title FROM documents d JOIN active a ON a.generation=d.generation WHERE d.shareable='html'",
          ),
        ).toEqual([{ normalized_title: 'edited title' }]),
      { timeout: 55_000, interval: 100 },
    )
    const beforeArchive = await index.exec(
      "SELECT generation FROM active WHERE id='html'",
    )
    for (const action of ['archive', 'unarchive']) {
      const response = await worker.fetch('/api/projects/search-project', {
        method: 'POST',
        headers: {
          Cookie: sessionCookie(owner.sessionToken),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action }),
      })
      expect(response.status, await response.clone().text()).toBe(200)
      // Also reconcile explicitly: archived projects must remain in the inventory.
      await searchProbe('ws-search').sync()
      expect(
        await index.exec("SELECT generation FROM active WHERE id='html'"),
      ).toEqual(beforeArchive)
      expect(
        await index.exec(
          "SELECT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'visible' AND c.shareable='html'",
        ),
      ).toEqual([{ shareable: 'html' }])
    }
    expect(
      (await env.BUCKET.head(
        await searchTextKey('ws-search', 'html', 'v-html', '/index.html'),
      ))!.version,
    ).toBe(original!.version)
    // Description currently has no editing service; D1 is its authoritative
    // input. Like every application write, the change also moves updated_at.
    await env.DB.prepare(
      "UPDATE shareables SET description='changeddescription',updated_at=? WHERE id='pdf'",
    )
      .bind(new Date().toISOString())
      .run()
    await searchProbe('ws-search').sync()
    expect(
      await index.exec(
        "SELECT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'changeddescription'",
      ),
    ).toEqual([{ shareable: 'pdf' }])
    expect(
      await index.exec(
        "SELECT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'descriptiononly' AND c.shareable='pdf'",
      ),
    ).toEqual([])
    const tables = await index.exec(
      "SELECT sql FROM sqlite_master WHERE type='table'",
    )
    for (const table of tables)
      expect(table.sql).not.toMatch(
        /\b(grants|memberships|link_expires_at|credentials)\b/iu,
      )
    for (const [table, columns] of Object.entries({
      file_policy: [
        'id',
        'owner',
        'container',
        'visibility',
        'expires',
        'suspended',
      ],
      container_policy: ['id', 'kind', 'base', 'creator', 'archived'],
      workspace_policy: ['singleton', 'links'],
    })) {
      expect(
        (await index.exec(`PRAGMA table_info(${table})`)).map(
          (row) => row.name,
        ),
      ).toEqual(columns)
    }
    await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', {
      name: 'ws-search:0@apac-ne',
    })
    await env.DB.prepare("DELETE FROM shareables WHERE id='html'").run()
    await env.BUCKET.put(
      await searchTextKey('ws-search', 'html', 'staged', '/index.html'),
      'staged',
    )
    await expect(
      worker.scheduled({ cron: '*/5 * * * *' }),
    ).resolves.toMatchObject({ outcome: 'ok' })
    // A persisted sweep can be at its last batch after eviction. The next
    // sweep, due twice a day, must discover the deletion within the 24-hour bound.
    await searchProbe('ws-search').resumeAt(
      Date.now() + 12 * 60 * 60_000 + 60_000,
    )
    expect(
      await index.exec("SELECT * FROM serving_chunks WHERE shareable='html'"),
    ).toEqual([])
    expect(
      (
        await env.BUCKET.list({
          prefix: 'search-text/@apac-ne/ws-search/html/',
        })
      ).objects,
    ).toEqual([])
    expect(await env.BUCKET.head('artifacts/search/html')).not.toBeNull()
  }, 60_000)

  test.each(['html', 'md'])(
    'workspace search indexes %s static-site creation and inherited version commits within a minute',
    async (extension) => {
      const owner = {
        workspaceId: `ws-site-${extension}`,
        userId: `site-${extension}-user`,
        email: `site-${extension}@example.test`,
        name: 'Site',
        sessionToken: `site-${extension}-session`,
      }
      await seedRuntimeUser(owner)
      const boundary = 'search-site-boundary'
      const initial = [
        [
          `index.${extension}`,
          extension === 'md' ? '# Entrypoint body' : '<h1>Entrypoint body</h1>',
        ],
        ['secondary.md', '# Secondary body'],
        ['deleted.html', '<p>Removed page</p>'],
        ['local.js', 'const a="日本語外部"'],
        ['local.json', '{"a":"日本語構造"}'],
      ]
      const form = initial
        .flatMap(([path, body]) => [
          `--${boundary}`,
          `Content-Disposition: form-data; name="file"; filename="${path}"`,
          'Content-Type: text/plain',
          '',
          body,
        ])
        .concat([
          `--${boundary}`,
          'Content-Disposition: form-data; name="visibility"',
          '',
          'private',
          `--${boundary}--`,
          '',
        ])
        .join('\r\n')
      const response = await worker.fetch(
        '/api/shareables/uploads?artifact_kind=static_site',
        {
          method: 'POST',
          headers: {
            Cookie: sessionCookie(owner.sessionToken),
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
          },
          body: form,
        },
      )
      expect(response.status, await response.clone().text()).toBe(200)
      const created = (await response.json()) as {
        id: string
        versionId: string
      }
      const env = await worker.getEnv()
      const index = await worker.getDurableObjectStorage(
        'WORKSPACE_SEARCH_INDEX',
        { name: `${owner.workspaceId}:0@apac-ne` },
      )
      await vi.waitFor(
        async () => {
          expect(
            await index.exec(
              'SELECT path FROM documents d JOIN active a ON a.generation=d.generation WHERE d.shareable=? ORDER BY path',
              created.id,
            ),
          ).toEqual([
            { path: '/deleted.html' },
            { path: `/index.${extension}` },
            { path: '/secondary.md' },
          ])
          expect(
            await index.exec(
              "SELECT DISTINCT c.path FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'body : Entrypoint' AND c.shareable=?",
              created.id,
            ),
          ).toEqual([{ path: `/index.${extension}` }])
          expect(
            await index.exec(
              "SELECT DISTINCT c.path FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'body : Secondary' AND c.shareable=?",
              created.id,
            ),
          ).toEqual([{ path: '/secondary.md' }])
          const object = await env.BUCKET.get(
            await searchTextKey(
              owner.workspaceId,
              created.id,
              created.versionId,
              `/index.${extension}`,
            ),
          )
          expect(await object?.json()).toMatchObject({
            body: 'Entrypoint body',
            script: expect.stringContaining('日本語外部 日本語構造'),
          })
        },
        { timeout: 55_000, interval: 100 },
      )
      const next = [
        `--${boundary}`,
        `Content-Disposition: form-data; name="file"; filename="index.${extension}"`,
        'Content-Type: text/plain',
        '',
        extension === 'md' ? '# Replacement body' : '<h1>Replacement body</h1>',
        `--${boundary}--`,
        '',
      ].join('\r\n')
      const updated = await worker.fetch(
        `/api/shareables/${created.id}/versions?artifact_kind=static_site&base_version=${created.versionId}&delete_path=%2Fdeleted.html`,
        {
          method: 'POST',
          headers: {
            Cookie: sessionCookie(owner.sessionToken),
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
          },
          body: next,
        },
      )
      expect(updated.status, await updated.clone().text()).toBe(200)
      const version = (await updated.json()) as { versionId: string }
      await vi.waitFor(
        async () => {
          expect(
            await index.exec(
              'SELECT DISTINCT version,path FROM serving_chunks WHERE shareable=? ORDER BY path',
              created.id,
            ),
          ).toEqual([
            { version: version.versionId, path: `/index.${extension}` },
            { version: version.versionId, path: '/secondary.md' },
          ])
          expect(
            await index.exec(
              "SELECT DISTINCT c.path FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'body : Replacement' AND c.shareable=?",
              created.id,
            ),
          ).toEqual([{ path: `/index.${extension}` }])
          expect(
            await index.exec(
              "SELECT DISTINCT c.path FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'body : Entrypoint' AND c.shareable=?",
              created.id,
            ),
          ).toEqual([])

          const object = await env.BUCKET.get(
            await searchTextKey(
              owner.workspaceId,
              created.id,
              version.versionId,
              `/index.${extension}`,
            ),
          )
          expect(await object?.json()).toMatchObject({
            body: 'Replacement body',
            script: expect.stringContaining('日本語外部 日本語構造'),
          })
          expect(
            (
              await env.BUCKET.list({
                prefix: `search-text/@apac-ne/${owner.workspaceId}/${created.id}/${created.versionId}/`,
              })
            ).objects,
          ).toEqual([])
        },
        { timeout: 55_000, interval: 100 },
      )
      const rejected = await worker.fetch(
        `/api/shareables/${created.id}/versions?artifact_kind=static_site&base_version=${created.versionId}`,
        {
          method: 'POST',
          headers: {
            Cookie: sessionCookie(owner.sessionToken),
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
          },
          body: next,
        },
      )
      expect(rejected.status).toBe(409)
      expect(
        await index.exec(
          'SELECT DISTINCT version FROM serving_chunks WHERE shareable=?',
          created.id,
        ),
      ).toEqual([{ version: version.versionId }])
    },
    120_000,
  )

  test('workspace search resumes backfill and format rebuild, recovers missed signals and cleans deleted source workspaces', async () => {
    const owner = {
      workspaceId: 'ws-backfill',
      userId: 'backfill-user',
      email: 'backfill@example.test',
      name: 'Backfill',
      sessionToken: 'backfill-session',
    }
    await seedRuntimeUser(owner)
    const env = await worker.getEnv()
    const now = '2026-07-30T00:00:00.000Z'
    await env.DB.prepare(
      "INSERT INTO artifact_containers (id,workspace_id,kind,owner_user_id,created_by_id,name,created_at,updated_at) VALUES ('backfill-inbox',?,'inbox',?,?,'Inbox',?,?)",
    )
      .bind(owner.workspaceId, owner.userId, owner.userId, now, now)
      .run()
    for (let n = 0; n < 12; n++) {
      const id = `backfill-${String(n).padStart(2, '0')}`
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO shareables (id,workspace_id,owner_user_id,name,container_id,artifact_kind,visibility,current_version_id,created_at,updated_at) VALUES (?,?,?,?,'backfill-inbox','html_page','private',?,?,?)",
        ).bind(id, owner.workspaceId, owner.userId, id, `v-${id}`, now, now),
        env.DB.prepare(
          "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES (?,?,'html_page','published','/index.html',?,100,'sha',?,?)",
        ).bind(`v-${id}`, id, `artifacts/backfill/${id}`, owner.userId, now),
      ])
      await env.BUCKET.put(
        `artifacts/backfill/${id}`,
        n === 0
          ? '<p>searchablebody フロントエンドエンジニア エンジニア募集</p>'
          : '<p>searchablebody</p>',
      )
    }
    const index = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      { name: 'ws-backfill:0@apac-ne' },
    )
    // The pause trigger needs the tables a first sync creates.
    await searchProbe('ws-backfill').ensureSchema()
    expect(await index.exec('SELECT * FROM active')).toEqual([])
    await index.exec(
      "CREATE TRIGGER pause_backfill BEFORE INSERT ON chunks WHEN (SELECT shareable FROM documents WHERE id=NEW.document)='backfill-11' BEGIN SELECT RAISE(ABORT,'hold backfill'); END",
    )
    await expect(
      worker.scheduled({ cron: '*/5 * * * *' }),
    ).resolves.toMatchObject({ outcome: 'ok' })
    await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', {
      name: 'ws-backfill:0@apac-ne',
    })
    expect(
      await index.exec("SELECT * FROM active WHERE id='backfill-11'"),
    ).toEqual([])
    const publishedAt = Date.now()
    const boundary = 'backfill-publication'
    const form = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="fresh.html"',
      'Content-Type: text/html',
      '',
      '<p>freshduringbackfill</p>',
      `--${boundary}`,
      'Content-Disposition: form-data; name="visibility"',
      '',
      'private',
      `--${boundary}--`,
      '',
    ].join('\r\n')
    const response = await worker.fetch('/api/shareables/uploads', {
      method: 'POST',
      headers: {
        Cookie: sessionCookie(owner.sessionToken),
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: form,
    })
    expect(response.status, await response.clone().text()).toBe(200)
    const published = (await response.json()) as {
      id: string
      versionId: string
    }
    await vi.waitFor(
      async () => {
        expect(
          await index.exec(
            "SELECT c.version FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'body : freshduringbackfill' AND c.shareable=?",
            published.id,
          ),
        ).toEqual([{ version: published.versionId }])
      },
      { timeout: 55_000, interval: 100 },
    )
    expect(Date.now() - publishedAt).toBeLessThan(60_000)
    expect(
      await index.exec("SELECT * FROM active WHERE id='backfill-11'"),
    ).toEqual([])
    expect(
      await index.exec(
        "SELECT DISTINCT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'searchablebody' AND c.shareable='backfill-00'",
      ),
    ).toEqual([{ shareable: 'backfill-00' }])
    const pendingRetry = await index.exec(
      "SELECT retry_at FROM pending WHERE id='backfill-11'",
    )
    expect(pendingRetry).toEqual([{ retry_at: expect.any(Number) }])
    const retryAt = Number(pendingRetry[0].retry_at)
    expect(retryAt).toBeGreaterThan(Date.now())
    const alarm = await searchProbe('ws-backfill').nextAlarm()
    expect(alarm).not.toBeNull()
    expect(alarm).toBeGreaterThan(Date.now())
    expect(alarm).toBeLessThanOrEqual(retryAt)
    await index.exec('DROP TRIGGER pause_backfill')
    // Exercise the stored deadline through the alarm path, without another sync.
    await searchProbe('ws-backfill').resumeAt(retryAt)
    // Alarm continuations survive eviction; the test does not invoke a second import path.
    await vi.waitFor(
      async () => {
        expect(
          await index.exec('SELECT count(*) AS count FROM active'),
        ).toEqual([{ count: 13 }])
      },
      { timeout: 55_000, interval: 100 },
    )
    const generation = await index.exec(
      "SELECT generation FROM active WHERE id='backfill-00'",
    )
    await env.DB.prepare(
      "UPDATE shareables SET title_override='Renamed',updated_at='2026-08-01' WHERE id='backfill-00'",
    ).run()
    expect(
      await index.exec(
        "SELECT normalized_title FROM documents d JOIN active a ON a.generation=d.generation WHERE d.shareable='backfill-00'",
      ),
    ).toEqual([{ normalized_title: 'backfill 00' }])
    // The feed finds this backdated write on the first cron, without scanning.
    await expect(
      worker.scheduled({ cron: '*/5 * * * *' }),
    ).resolves.toMatchObject({ outcome: 'ok' })
    expect(
      await index.exec(
        "SELECT normalized_title FROM documents d JOIN active a ON a.generation=d.generation WHERE d.shareable='backfill-00'",
      ),
    ).toEqual([{ normalized_title: 'renamed' }])
    expect(
      await index.exec("SELECT generation FROM active WHERE id='backfill-00'"),
    ).not.toEqual(generation)
    const generationsBeforeRebuild = await index.exec(
      'SELECT generation FROM active ORDER BY id',
    )
    await index.exec('DROP TABLE search_runs')
    await index.exec('UPDATE active SET format=0')
    // Model the explicit marker's target arriving at an older-format checkpoint.
    await index.exec(
      'INSERT OR REPLACE INTO rebuild(singleton,target) VALUES(1,0)',
    )
    await env.DB.prepare(
      "INSERT INTO search_index_workspace_rebuilds(workspace_id,target,completed) VALUES('ws-backfill',?,0) ON CONFLICT(workspace_id) DO UPDATE SET completed=0",
    )
      .bind(INDEX_FORMAT_VERSION)
      .run()
    await env.DB.prepare(
      "INSERT INTO search_index_ready(workspace_id) VALUES('ws-backfill') ON CONFLICT(workspace_id) DO NOTHING",
    ).run()
    const servingBefore = await index.exec(
      'SELECT count(*) AS count FROM serving_chunks',
    )
    await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', {
      name: 'ws-backfill:0@apac-ne',
    })
    expect(
      await index.exec('SELECT count(*) AS count FROM serving_chunks'),
    ).toEqual(servingBefore)
    expect(
      (await searchProbe('ws-backfill').search({ query: 'エンジ' })).items,
    ).toEqual([expect.objectContaining({ id: 'backfill-00' })])
    expect(
      (
        await searchProbe('ws-backfill').search({
          query: 'フロントエンドエンジ',
        })
      ).items,
    ).toEqual([])
    await expect(
      worker.scheduled({ cron: '*/5 * * * *' }),
    ).resolves.toMatchObject({ outcome: 'ok' })
    await vi.waitFor(
      async () => {
        expect(
          await index.exec(
            'SELECT count(*) AS count FROM active WHERE format=?',
            INDEX_FORMAT_VERSION,
          ),
        ).toEqual([{ count: 13 }])
      },
      { timeout: 55_000, interval: 100 },
    )
    expect(
      await index.exec('SELECT generation FROM active ORDER BY id'),
    ).not.toEqual(generationsBeforeRebuild)
    expect(
      await index.exec(
        "SELECT DISTINCT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'body : freshduringbackfill'",
      ),
    ).toEqual([{ shareable: published.id }])
    expect(
      (
        await searchProbe('ws-backfill').search({
          query: 'フロントエンドエンジ',
        })
      ).items,
    ).toEqual([expect.objectContaining({ id: 'backfill-00' })])
    // Stop after the first real storage chunk, preserving the serving generation.
    const oldVersion = await index.exec(
      "SELECT DISTINCT version FROM serving_chunks WHERE shareable='backfill-00'",
    )
    await index.exec(
      "CREATE TRIGGER pause_search_stage BEFORE INSERT ON chunks WHEN (SELECT count(*) FROM chunks WHERE document=NEW.document)>=1 BEGIN SELECT RAISE(ABORT,'test stage pause'); END",
    )
    await env.BUCKET.put(
      'artifacts/backfill/replacement',
      '<p>replacementhead ' + 'word '.repeat(60_000) + ' replacementtail</p>',
    )
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES ('replacement-version','backfill-00','html_page','published','/index.html','artifacts/backfill/replacement',300000,'next-sha',?,?)",
      ).bind(owner.userId, now),
      // Publishing a version moves updated_at to the time of the write.
      env.DB.prepare(
        "UPDATE shareables SET current_version_id='replacement-version',updated_at=? WHERE id='backfill-00'",
      ).bind(new Date().toISOString()),
    ])
    await expect(
      worker.scheduled({ cron: '*/5 * * * *' }),
    ).resolves.toMatchObject({ outcome: 'ok' })
    expect(
      await index.exec(
        "SELECT DISTINCT version FROM serving_chunks WHERE shareable='backfill-00'",
      ),
    ).toEqual(oldVersion)
    expect(
      await index.exec(
        "SELECT count(*) AS count FROM chunks c JOIN documents d ON d.id=c.document JOIN staging s ON s.generation=d.generation WHERE d.shareable='backfill-00'",
      ),
    ).toEqual([{ count: 1 }])
    await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', {
      name: 'ws-backfill:0@apac-ne',
    })
    expect(
      await index.exec(
        "SELECT DISTINCT version FROM serving_chunks WHERE shareable='backfill-00'",
      ),
    ).toEqual(oldVersion)
    const [stagedRetry] = await index.exec(
      "SELECT retry_at FROM pending WHERE id='backfill-00'",
    )
    expect(stagedRetry).toEqual({ retry_at: expect.any(Number) })
    const stagedRetryAt = Number(stagedRetry.retry_at)
    expect(stagedRetryAt).toBeGreaterThan(Date.now())
    expect(await searchProbe('ws-backfill').nextAlarm()).toEqual(stagedRetryAt)
    await index.exec('DROP TRIGGER pause_search_stage')
    await searchProbe('ws-backfill').resumeAt(stagedRetryAt)
    expect(
      await index.exec(
        "SELECT DISTINCT c.version FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'replacementtail' AND c.shareable='backfill-00'",
      ),
    ).toEqual([{ version: 'replacement-version' }])
    expect(
      await index.exec(
        "SELECT count(*) AS count FROM documents WHERE shareable='backfill-00' AND version!='replacement-version'",
      ),
    ).toEqual([{ count: 0 }])
    // More than one R2 listing page includes abandoned and superseded extraction.
    for (let n = 0; n < 105; n++)
      await env.BUCKET.put(
        `search-text/@apac-ne/ws-backfill/backfill-00/staged-${n}/index.html`,
        'abandoned',
      )
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO workspaces (id,hd,name,created_at,plan,storage_used_bytes,storage_updated_at) VALUES ('ws-destination',NULL,'Destination',?,'free',0,?)",
      ).bind(now, now),
      env.DB.prepare(
        "UPDATE shareables SET workspace_id='ws-destination' WHERE workspace_id='ws-backfill'",
      ),
      env.DB.prepare(
        "UPDATE artifact_containers SET workspace_id='ws-destination' WHERE workspace_id='ws-backfill'",
      ),
      env.DB.prepare(
        "UPDATE users SET workspace_id='ws-destination' WHERE workspace_id='ws-backfill'",
      ),
      env.DB.prepare("DELETE FROM workspaces WHERE id='ws-backfill'"),
    ])
    expect(
      await env.DB.prepare(
        "SELECT workspace_id FROM search_index_ready WHERE workspace_id='ws-backfill'",
      ).first(),
    ).not.toBeNull()
    await expect(
      worker.scheduled({ cron: '*/5 * * * *' }),
    ).resolves.toMatchObject({ outcome: 'ok' })
    const destination = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      { name: 'ws-destination:0@apac-ne' },
    )
    await vi.waitFor(
      async () => {
        expect(await index.exec('SELECT * FROM active')).toEqual([])
        expect(
          (
            await env.BUCKET.list({
              prefix: 'search-text/@apac-ne/ws-backfill/',
            })
          ).objects,
        ).toEqual([])
        expect(
          await destination.exec('SELECT count(*) AS count FROM active'),
        ).toEqual([{ count: 13 }])
      },
      { timeout: 55_000, interval: 100 },
    )
    expect(
      await env.BUCKET.head('artifacts/backfill/backfill-00'),
    ).not.toBeNull()
  }, 180_000)

  test.each([
    ['private_channel', 'file'],
    ['dm', 'file'],
    ['private_channel', 'static_site'],
    ['dm', 'static_site'],
  ] as const)(
    'workspace search follows bridge %s %s publish branches',
    async (conversationKind, contentKind) => {
      const owner = {
        workspaceId: 'ws-bridge-search',
        userId: 'bridge-search-owner',
        email: 'bridge-search@example.test',
        name: 'Bridge Search',
        sessionToken: 'bridge-search-owner-session',
      }
      await seedRuntimeUser(owner)
      const env = await worker.getEnv()
      const now = '2026-07-30T00:00:00.000Z'
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO users (id,email,email_verified,name,created_at,updated_at,workspace_id,kind) VALUES ('search-bot','search-bot@bots.artifactshare.invalid',1,'Search bot',?,?,'ws-bridge-search','bot')",
        ).bind(now, now),
        env.DB.prepare(
          "INSERT INTO workspace_members (workspace_id,user_id,role,status,created_at,updated_at) VALUES ('ws-bridge-search','search-bot','member','active',?,?)",
        ).bind(now, now),
        env.DB.prepare(
          "INSERT INTO artifact_containers (id,workspace_id,kind,created_by_id,name,base_visibility,created_at,updated_at) VALUES ('search-fallback','ws-bridge-search','project',?,'Fallback','private',?,?)",
        ).bind(owner.userId, now, now),
        env.DB.prepare(
          "INSERT INTO artifact_containers (id,workspace_id,kind,created_by_id,name,base_visibility,created_at,updated_at) VALUES ('search-mapped','ws-bridge-search','project',?,'Mapped','private',?,?)",
        ).bind(owner.userId, now, now),
        env.DB.prepare(
          "INSERT INTO project_share_defaults (id,project_container_id,email,role,created_at,updated_at) VALUES ('search-fallback-grant','search-fallback','search-bot@bots.artifactshare.invalid','contributor',?,?)",
        ).bind(now, now),
        env.DB.prepare(
          "INSERT INTO project_share_defaults (id,project_container_id,email,role,created_at,updated_at) VALUES ('search-mapped-grant','search-mapped','search-bot@bots.artifactshare.invalid','contributor',?,?)",
        ).bind(now, now),
        env.DB.prepare(
          "INSERT INTO agent_profiles (id,user_id,workspace_id,created_at) VALUES ('search-agent','search-bot','ws-bridge-search',?)",
        ).bind(now),
        env.DB.prepare(
          "INSERT INTO bridge_authorities (id,workspace_id,bot_user_id,agent_profile_id,source_kind,source_installation_id,external_workspace_id,fallback_project_id,created_at,updated_at) VALUES ('search-bridge','ws-bridge-search','search-bot','search-agent','qm','search-install','search-external','search-fallback',?,?)",
        ).bind(now, now),
        env.DB.prepare(
          "INSERT INTO bridge_conversations (id,bridge_authority_id,project_id,conversation_kind,privacy_ceiling,privacy_epoch,created_at,updated_at) VALUES ('search-mapping','search-bridge','search-mapped','private_channel','private',1,?,?)",
        ).bind(now, now),
        env.DB.prepare(
          "INSERT INTO bridge_conversation_ids (mapping_id,bridge_authority_id,external_conversation_id,created_at) VALUES ('search-mapping','search-bridge','search-channel',?)",
        ).bind(now),
        env.DB.prepare(
          "INSERT INTO sessions (id,user_id,token,expires_at,created_at,updated_at) VALUES ('search-bot-session','search-bot','search-bot-bearer','2099-01-01',?,?)",
        ).bind(now, now),
        env.DB.prepare(
          "INSERT INTO cli_family_authorities (family_id,user_id,preset,workspace_id,project_id,project_name_snapshot,agent_profile_id,bridge_authority_id,status,created_at,updated_at) VALUES ('search-family','search-bot','agent','ws-bridge-search','search-fallback','Fallback','search-agent','search-bridge','active',?,?)",
        ).bind(now, now),
        env.DB.prepare(
          "INSERT INTO cli_session_authorities (session_id,family_id,kind,preset,workspace_id,project_id,agent_profile_id,created_at) VALUES ('search-bot-session','search-family','family','agent','ws-bridge-search','search-fallback','search-agent',?)",
        ).bind(now),
        env.DB.prepare(
          "INSERT INTO cli_refresh_credentials (id,user_id,token_hash,expires_at,created_at,family_id) VALUES ('search-refresh','search-bot','search-refresh-hash','2099-01-01',?,'search-family')",
        ).bind(now),
        env.DB.prepare(
          "INSERT INTO cli_refresh_sessions (session_id,credential_id,family_id) VALUES ('search-bot-session','search-refresh','search-family')",
        ),
      ])
      const index = await worker.getDurableObjectStorage(
        'WORKSPACE_SEARCH_INDEX',
        { name: 'ws-bridge-search:0@apac-ne' },
      )
      let artifactId: string | undefined
      const operations =
        contentKind === 'file'
          ? ['publish', 'update', 'append']
          : ['publish', 'update']
      for (const operation of operations) {
        const text = `# bridge${operation}body`
        const path = contentKind === 'file' ? 'note.md' : '/index.md'
        const metadata = {
          schema_version: 1,
          request_id: `search-${operation}`,
          operation,
          requested_audience: 'private',
          ...(artifactId ? { target_artifact_id: artifactId } : {}),
          source: {
            kind: 'qm',
            installation_id: 'search-install',
            external_workspace_id: 'search-external',
          },
          conversation: {
            current_id:
              conversationKind === 'dm' ? 'search-dm' : 'search-channel',
            ids: [conversationKind === 'dm' ? 'search-dm' : 'search-channel'],
            kind: conversationKind,
          },
          requester: {
            stable_id: 'search-person',
            verified_email: owner.email,
          },
          content: {
            kind: contentKind,
            files: [
              {
                index: 0,
                path,
                media_type: 'text/markdown',
                size: new TextEncoder().encode(text).byteLength,
                sha256: createHash('sha256').update(text).digest('hex'),
              },
            ],
          },
        }
        const boundary = 'search-bridge-boundary'
        const form = [
          `--${boundary}`,
          'Content-Disposition: form-data; name="metadata"',
          '',
          JSON.stringify(metadata),
          `--${boundary}`,
          `Content-Disposition: form-data; name="file"; filename="${path}"`,
          'Content-Type: text/markdown',
          '',
          text,
          `--${boundary}--`,
          '',
        ].join('\r\n')
        const response = await worker.fetch('/api/bridge/v1/requests', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer search-bot-bearer',
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
          },
          body: form,
        })
        expect(response.status, await response.clone().text()).toBe(200)
        const result = (await response.json()) as {
          data: { artifact: { id: string }; version_id: string }
        }
        artifactId = result.data.artifact.id
        await vi.waitFor(
          async () => {
            expect(
              await index.exec(
                'SELECT DISTINCT version FROM serving_chunks WHERE shareable=?',
                result.data.artifact.id,
              ),
            ).toEqual([{ version: result.data.version_id }])
            expect(
              await index.exec(
                'SELECT DISTINCT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH ? AND c.shareable=?',
                `body : bridge${operation}body`,
                result.data.artifact.id,
              ),
            ).toHaveLength(1)
          },
          { timeout: 55_000, interval: 100 },
        )
      }
    },
    180_000,
  )

  test('workspace search preserves oversized body and script tails and distinguishes long FTS tokens', async () => {
    // Generated fixtures exercise storage limits without committing megabytes or rendering a browser.
    const owner = {
      workspaceId: 'ws-search-large',
      userId: 'search-large-user',
      email: 'large@example.test',
      name: 'Large',
      sessionToken: 'large-session',
    }
    await seedRuntimeUser(owner)
    const env = await worker.getEnv()
    const now = '2026-07-30T00:00:00.000Z'
    await env.DB.prepare(
      "INSERT INTO artifact_containers (id,workspace_id,kind,owner_user_id,created_by_id,name,created_at,updated_at) VALUES ('large-inbox',?,'inbox',?,?,'Inbox',?,?)",
    )
      .bind(owner.workspaceId, owner.userId, owner.userId, now, now)
      .run()
    const longPrefix = 'a'.repeat(40_000)
    const inputs = [
      { id: 'control', body: 'healthycontrol' },
      { id: 'long-a', body: longPrefix + 'suffixalpha' },
      { id: 'long-b', body: longPrefix + 'suffixbravo' },
      {
        id: 'large',
        body:
          'bodyhead ' +
          'content '.repeat(16_381) +
          'beforeboundary afterboundary ' +
          'content '.repeat(1_180_000 - 16_381) +
          ' bodytail',
      },
    ]
    for (const input of inputs) {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO shareables (id,workspace_id,owner_user_id,name,container_id,artifact_kind,visibility,current_version_id,created_at,updated_at) VALUES (?,?,?,?,'large-inbox','html_page','private',?,?,?)",
        ).bind(
          input.id,
          owner.workspaceId,
          owner.userId,
          input.id,
          `v-${input.id}`,
          now,
          now,
        ),
        env.DB.prepare(
          "INSERT INTO versions (id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES (?,?,'html_page','published','/index.html',?,100,'sha',?,?)",
        ).bind(
          `v-${input.id}`,
          input.id,
          `artifacts/large/${input.id}`,
          owner.userId,
          now,
        ),
      ])
      await env.BUCKET.put(
        `artifacts/large/${input.id}`,
        `<p>${input.body}</p>`,
      )
    }
    await env.DB.prepare(
      "UPDATE shareables SET artifact_kind='static_site' WHERE id='large'",
    ).run()
    await env.DB.prepare(
      "UPDATE versions SET artifact_kind='static_site' WHERE id='v-large'",
    ).run()
    for (const [path, contents] of [
      [
        '/local.js',
        'const a="日本 ' +
          'scriptcontent '.repeat(330_000) +
          ' scriptboundary"',
      ],
      [
        '/local.json',
        JSON.stringify({
          label:
            '日本 jsonboundary ' +
            'scriptcontent '.repeat(330_000) +
            ' scripttail',
        }),
      ],
    ]) {
      const key = `artifacts/large/site${path}`
      await env.BUCKET.put(key, contents)
      await env.DB.prepare(
        "INSERT INTO version_files (id,version_id,path,r2_key,mime_type,size_bytes,sha256,created_at) VALUES (?,'v-large',?,?,'text/plain',?,'sha',?)",
      )
        .bind(path, path, key, new TextEncoder().encode(contents).length, now)
        .run()
    }

    await env.WORKSPACE_SEARCH_INDEX.getByName(
      'ws-search-large:0@apac-ne',
    ).sync('ws-search-large')
    const index = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      { name: 'ws-search-large:0@apac-ne' },
    )
    await vi.waitFor(
      async () => {
        expect(
          await index.exec(
            "SELECT DISTINCT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH 'bodytail'",
          ),
        ).toEqual([{ shareable: 'large' }])
      },
      { timeout: 55_000, interval: 100 },
    )
    for (const [term, id] of [
      ['healthycontrol', 'control'],
      ['bodyhead', 'large'],
      ['bodytail', 'large'],
      ['scripttail', 'large'],
      ['scriptboundary', 'large'],
      ['jsonboundary', 'large'],
    ]) {
      expect(
        await index.exec(
          'SELECT DISTINCT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH ?',
          term,
        ),
      ).toEqual([{ shareable: id }])
    }
    for (const input of inputs.filter((entry) =>
      entry.id.startsWith('long-'),
    )) {
      const normalized = normalizeSearchText(input.body)
      for (const term of [`"${normalized}"`, normalized.split(' ').at(-1)!])
        expect(
          await index.exec(
            'SELECT DISTINCT c.shareable FROM search JOIN serving_chunks c ON c.id=search.rowid WHERE search MATCH ?',
            term,
          ),
        ).toEqual([{ shareable: input.id }])
    }
    for (const [term, ordinal] of [
      ['beforeboundary', 0],
      ['afterboundary', 1],
    ] as const) {
      expect(
        await index.exec(
          'SELECT c.ordinal FROM search JOIN chunks c ON c.id=search.rowid JOIN serving_chunks active ON active.id=c.id WHERE search MATCH ?',
          term,
        ),
      ).toEqual([{ ordinal }])
    }
    const probe = searchProbe(owner.workspaceId)
    // Both use production sync above: the first phrase is within a chunk, the
    // second needs the seam written by ingestion at the verified boundary.
    for (const query of ['bodyhead content', 'beforeboundary afterboundary']) {
      expect((await probe.search({ query })).items, query).toEqual([
        expect.objectContaining({ id: 'large', tier: 'phrase' }),
      ])
    }
    const sizes = await index.exec(
      'SELECT max(length(CAST(title AS BLOB))) AS title,max(length(CAST(body AS BLOB))) AS body,max(length(CAST(script AS BLOB))) AS script FROM search',
    )
    for (const size of Object.values(sizes[0]))
      expect(Number(size)).toBeLessThanOrEqual(COLUMN_BYTES)
    expect(
      await index.exec(
        "SELECT sum(length(s.body)) AS count FROM snippets s JOIN documents d ON d.id=s.document JOIN active a ON a.generation=d.generation WHERE d.shareable='large'",
      ),
    ).toEqual([{ count: 200000 }])
    const extracted = await env.BUCKET.get(
      await searchTextKey('ws-search-large', 'large', 'v-large', '/index.html'),
    )
    const payload = await extracted!.json<{ body: string; script: string }>()
    expect(createHash('sha256').update(payload.body).digest('hex')).toBe(
      createHash('sha256')
        .update(inputs[3].body.replace(/\s+/gu, ' ').trim())
        .digest('hex'),
    )
    expect(new TextEncoder().encode(payload.script).length).toBeGreaterThan(
      8 * 1024 * 1024,
    )
    expect(
      await index.exec(
        'SELECT count(*) AS count FROM search WHERE length(CAST(title AS BLOB))+length(CAST(body AS BLOB))+length(CAST(script AS BLOB))+1024 >= 1048576',
      ),
    ).toEqual([{ count: 0 }])
    expect(payload.script.endsWith('scripttail')).toBe(true)
  }, 120_000)
})
