import type { IndexSearchInput } from '../app/services/search-index/query'
import { INDEX_FORMAT_VERSION } from '../app/services/search-index/normalize'
import { writeFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import {
  worker,
  searchProbe,
  sessionCookie,
  seedRuntimeUser,
} from './worker-harness'

test('workspace search benchmark smoke', async () => {
  const size = Number(process.env.SEARCH_BENCHMARK_SIZE ?? 40)
  const warmup = Number(process.env.SEARCH_BENCHMARK_WARMUP ?? 1)
  const samples = Number(process.env.SEARCH_BENCHMARK_SAMPLES ?? 2)
  const workspace = `search-benchmark-${crypto.randomUUID()}`
  const invoke = async (action: string) => {
    const response = await worker.fetch('/__test/search-index', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, workspace, size, warmup, samples }),
    })
    expect(response.status, await response.clone().text()).toBe(200)
    return response.json()
  }
  await invoke('seedSearch')
  const measurement = (await invoke('measureSearch')) as {
    p95: number
    classes: Array<{
      query: string
      durations: number[]
      p95: number
      result: {
        total: { value: number; relation: string }
        items: Array<{ id: string; groupSize: number }>
      }
    }>
    queries: string[]
    suggestionDurations: number[]
    paletteDurations: number[]
    result: {
      total: { value: number; relation: string }
      items: Array<{ id: string; groupSize: number }>
    }
  }
  expect(Number.isFinite(measurement.p95)).toBe(true)
  expect(measurement.p95).toBeGreaterThanOrEqual(0)
  const groupCount = size - 1 - (size >= 4 ? 1 : 0)
  expect(measurement.result.total).toEqual({
    value: Math.min(groupCount, 1000),
    relation: groupCount > 1000 ? 'gte' : 'eq',
  })
  expect(measurement.result.items.length).toBe(Math.min(20, groupCount))
  expect(
    measurement.result.items.every(
      (item) => item.id !== `${workspace}-${size - 1}` && item.groupSize >= 1,
    ),
  ).toBe(true)
  if (size >= 4)
    expect(
      measurement.result.items.find((item) => item.id === `${workspace}-0`),
    ).toMatchObject({ groupSize: 2 })
  expect(measurement.suggestionDurations).toHaveLength(samples)
  expect(measurement.paletteDurations).toHaveLength(samples)
  // Every hundredth file has the rare terms. The final file is denied; the
  // penultimate file (size >= 4) shares file 0's title and rare-term body.
  const rareGroupCount =
    Math.ceil((size - 1) / 100) - (size >= 4 && (size - 2) % 100 === 0 ? 1 : 0)
  const expectedCounts: Record<string, number> = {
    payload: groupCount,
    rareword: rareGroupCount,
    'rareword partner': rareGroupCount,
    lpha: groupCount,
    '': groupCount,
  }
  expect(measurement.classes.map(({ query }) => query)).toEqual(
    Object.keys(expectedCounts),
  )
  for (const entry of measurement.classes) {
    expect(entry.durations).toHaveLength(samples)
    expect(Number.isFinite(entry.p95)).toBe(true)
    const expectedCount = expectedCounts[entry.query]
    expect(entry.result.total, entry.query).toEqual({
      value: Math.min(expectedCount, 1000),
      relation: expectedCount > 1000 ? 'gte' : 'eq',
    })
    expect(entry.result.items, entry.query).toHaveLength(
      Math.min(20, expectedCount),
    )
    for (const item of entry.result.items) {
      const duplicate =
        size >= 4 &&
        (item.id === `${workspace}-0` || item.id === `${workspace}-${size - 2}`)
      expect(item.groupSize, `${entry.query}: ${item.id}`).toBe(
        duplicate ? 2 : 1,
      )
    }
    if (
      (entry.query === 'rareword' || entry.query === 'rareword partner') &&
      size > 1
    )
      expect(
        entry.result.items.find((item) => item.id === `${workspace}-0`),
        entry.query,
      ).toMatchObject({ groupSize: size >= 4 ? 2 : 1 })
    expect(
      entry.result.items.some((item) => item.id === `${workspace}-${size - 1}`),
    ).toBe(false)
  }
  const percentile = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]
  const report = JSON.stringify({
    classes: measurement.classes.map(({ query, durations, p95 }) => ({
      query,
      durations,
      p95,
    })),
    suggestionP95: percentile(measurement.suggestionDurations),
    paletteP95: percentile(measurement.paletteDurations),
    benchmark: 'member-first-page-count',
    size,
    warmup,
    samples,
    p95: measurement.p95,
    runtime: 'Workers',
    eligibilityRate: (size - 1) / size,
  })
  console.log(report)
  if (process.env.SEARCH_BENCHMARK_REPORT)
    await writeFile(process.env.SEARCH_BENCHMARK_REPORT, report + '\n')
}, 600000)

test('workspace search RPC ranks active pages, cross-chunk evidence and literal syntax', async () => {
  const probe = searchProbe(`query-${crypto.randomUUID()}`)
  await probe.seedDocuments([
    { id: 'title', title: 'alpha beta', chunks: [{ body: '' }] },
    { id: 'phrase', title: 'Phrase', chunks: [{ body: 'alpha beta' }] },
    { id: 'all', title: 'Scattered', chunks: [{ body: 'alpha filler beta' }] },
    {
      id: 'split',
      title: 'Split',
      chunks: [{ body: 'alpha' }, { body: 'beta' }],
    },
    {
      id: 'site',
      title: 'Site',
      path: 'a.html',
      chunks: [{ body: 'alpha filler beta' }],
    },
    {
      id: 'site',
      title: 'Site',
      path: 'z.html',
      chunks: [{ body: 'alpha beta' }],
    },
    {
      id: 'staged',
      title: 'alpha beta staging',
      generation: 'staging',
      active: false,
      chunks: [{ body: 'alpha beta' }],
    },
    {
      id: 'old',
      title: 'alpha beta old',
      generation: 'old',
      active: false,
      chunks: [{ body: 'alpha beta' }],
    },
    {
      id: 'old',
      title: 'Unrelated',
      generation: 'new',
      chunks: [{ body: 'unrelated' }],
    },
    { id: 'substring', title: 'alphabet', chunks: [{ body: '' }] },
    { id: 'katakana', title: 'Katakana', chunks: [{ body: 'プログラミング' }] },
    {
      id: 'syntax',
      title: 'Syntax',
      chunks: [{ body: 'a b near title:x or' }],
    },
    { id: 'weight-title', title: 'weight-probe', chunks: [{ body: 'filler' }] },
    { id: 'weight-body', title: 'Body', chunks: [{ body: 'weight probe' }] },
    {
      id: 'weight-script',
      title: 'Script',
      chunks: [{ body: '', script: 'weight probe' }],
    },
    {
      id: 'newest',
      title: 'Newest',
      activityAt: '2026-10-01T00:00:00.000Z',
      chunks: [{ body: '' }],
    },
  ])
  const page = await probe.search({ query: 'alpha beta' })
  expect(page.items[0]).toMatchObject({ id: 'title', tier: 'title', rank: 1 })
  expect(page.items.find((row) => row.id === 'split')).toMatchObject({
    tier: 'phrase',
  })
  expect(page.items.at(-1)).toMatchObject({ id: 'all', tier: 'all' })
  expect(page.items.map((row) => row.id).sort()).toEqual([
    'all',
    'phrase',
    'site',
    'split',
    'title',
  ])
  expect(JSON.stringify(page)).not.toMatch(/score|bm25|staged/)
  expect(await probe.details({ query: 'alpha beta' }, ['site'])).toEqual([
    {
      id: 'site',
      path: 'z.html',
      excerpt: 'alpha beta',
      hasBody: true,
      matchedKeywords: ['alpha', 'beta'],
    },
  ])
  expect(
    (await probe.search({ query: 'weight probe' })).items.map((row) => row.id),
  ).toEqual(['weight-title', 'weight-body', 'weight-script'])
  expect(
    await probe.details({ query: 'weight absent', any: true }, [
      'weight-script',
    ]),
  ).toMatchObject([{ id: 'weight-script', matchedKeywords: ['weight'] }])
  // A single term reuses the page query for its keyword evidence; each term
  // of a longer query still has its own query.
  expect(await probe.detailsSearches({ query: 'alpha' }, ['site'])).toEqual({
    rows: [
      {
        id: 'site',
        path: 'z.html',
        excerpt: 'alpha beta',
        hasBody: true,
        matchedKeywords: ['alpha'],
      },
    ],
    searches: 1,
  })
  expect(
    (await probe.detailsSearches({ query: 'alpha beta' }, ['site'])).searches,
  ).toBe(3)
  expect(
    (await probe.detailsSearches({ query: 'alpha', any: true }, ['site']))
      .searches,
  ).toBe(2)
  expect(
    await probe.details({ query: 'alpha beta', sort: 'newest' }, ['site']),
  ).toEqual([
    {
      id: 'site',
      path: 'z.html',
      excerpt: 'alpha beta',
      hasBody: true,
      matchedKeywords: ['alpha', 'beta'],
    },
  ])
  expect(
    (await probe.search({ query: 'pha' })).items.map((row) => row.id),
  ).toContain('substring')
  expect(
    (await probe.search({ query: 'プログ' })).items.map((row) => row.id),
  ).toEqual(['katakana'])
  for (const query of ['a*', 'NEAR(a b)', 'title:x', 'OR'])
    expect((await probe.search({ query })).items.map((row) => row.id)).toEqual([
      'syntax',
    ])
  expect((await probe.search({ query: '"' })).items).toEqual([])
  expect((await probe.search({ query: '' })).items[0].id).toBe('newest')
  expect(
    (await probe.search({ query: 'alpha', allowedIds: [] })).items,
  ).toEqual([])
  const allowed = Array.from({ length: 2100 }, (_, i) => `missing-${i}`).concat(
    'title',
  )
  expect(
    (await probe.search({ query: 'alpha', allowedIds: allowed })).items.map(
      (row) => row.id,
    ),
  ).toEqual(['title'])
})

test('cold workspace search and group pages are exhausted with visibility protocol 2', async () => {
  const probe = searchProbe(`cold-visibility-${crypto.randomUUID()}`)
  const input: IndexSearchInput = {
    query: 'alpha',
    visibility: {
      protocol: 2,
      actor: 'reader',
      ownWorkspace: true,
      teamAdmin: false,
      identity: true,
      grants: [],
      defaults: [],
      recency: [],
      now: '2026-11-20T00:00:00.000Z',
    },
  }
  for (const page of [
    await probe.search(input),
    await probe.groupMembers(input, ['alpha']),
  ]) {
    expect(page).toEqual({
      items: [],
      nextCursor: null,
      visibilityProtocol: 2,
      incomplete: false,
    })
  }
})

test('search cookie routes reject anonymous callers and return the authenticated result shape', async () => {
  for (const path of [
    '/api/search',
    '/api/search-suggestions',
    '/api/search-logs',
  ]) {
    const response = await worker.fetch(path)
    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  }
  await seedRuntimeUser({
    workspaceId: 'search-route',
    userId: 'search-route-user',
    email: 'search-route@example.com',
    name: 'Search User',
    sessionToken: 'search-route-session',
  })
  // No indexing work is part of this cold-route fixture.
  const routeEnv = await worker.getEnv()
  await routeEnv.DB.prepare(
    'DELETE FROM search_index_policy_changes WHERE workspace_id=?',
  )
    .bind('search-route')
    .run()
  const response = await worker.fetch('/api/search?q=alpha', {
    headers: { Cookie: sessionCookie('search-route-session') },
  })
  expect(response.status, await response.clone().text()).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toMatchObject({
    items: [],
    total: { value: 0, relation: 'eq' },
    tier: 'all',
    relaxations: [],
    nextCursor: null,
    searchLogId: expect.any(String),
  })
})

test('external search preserves title-substring and body recall without exposing an ungranted file', async () => {
  await seedRuntimeUser({
    workspaceId: 'search-external',
    userId: 'search-external-user',
    email: 'search-external@example.com',
    name: 'External User',
    sessionToken: 'search-external-session',
  })
  await seedRuntimeUser({
    workspaceId: 'search-source',
    userId: 'search-source-owner',
    email: 'search-source@example.com',
    name: 'Source Owner',
    sessionToken: 'search-source-session',
  })
  const env = await worker.getEnv()
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO artifact_containers(id,workspace_id,kind,owner_user_id,created_by_id,name,created_at,updated_at) VALUES('search-source-home','search-source','inbox','search-source-owner','search-source-owner','Home','2026-09-15','2026-09-15')",
    ),
    env.DB.prepare(
      "INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at) VALUES('external-title','search-source','search-source-owner','alphabet','html_page','private','search-source-home','2026-09-15','2026-09-15','2026-09-15'),('external-body','search-source','search-source-owner','Body document','html_page','private','search-source-home','2026-09-15','2026-09-15','2026-09-15'),('external-denied','search-source','search-source-owner','Denied alphabet','html_page','private','search-source-home','2026-09-15','2026-09-15','2026-09-15')",
    ),
    env.DB.prepare(
      "INSERT INTO shareable_grants(shareable_id,granted_email,granted_at,granted_by) VALUES('external-title','search-external@example.com','2026-09-15','search-source-owner'),('external-body','search-external@example.com','2026-09-15','search-source-owner')",
    ),
  ])
  const probe = searchProbe('search-source')
  await probe.seedDocuments([
    { id: 'external-title', title: 'alphabet', chunks: [{ body: '' }] },
    {
      id: 'external-body',
      title: 'Body document',
      chunks: [{ body: 'needletoken in authorized text' }],
    },
    {
      id: 'external-denied',
      title: 'Denied alphabet',
      chunks: [{ body: 'needletoken forbidden excerpt' }],
    },
  ])
  // The directly seeded index represents this fixture's complete settled state.
  for (const workspace of ['search-source', 'search-external']) {
    await env.DB.batch([
      env.DB.prepare(
        'DELETE FROM search_index_changes WHERE workspace_id=?',
      ).bind(workspace),
      env.DB.prepare(
        'DELETE FROM search_index_policy_changes WHERE workspace_id=?',
      ).bind(workspace),
    ])
  }
  for (const [q, id] of [
    ['pha', 'external-title'],
    ['needletoken', 'external-body'],
  ]) {
    const response = await worker.fetch(`/api/search?q=${q}`, {
      headers: { Cookie: sessionCookie('search-external-session') },
    })
    expect(response.status, await response.clone().text()).toBe(200)
    const result = await response.json()
    expect(result).toMatchObject({
      total: { value: 1, relation: 'eq' },
      items: [{ id }],
    })
    expect(JSON.stringify(result)).not.toMatch(
      /Denied alphabet|forbidden excerpt|external-denied/,
    )
    const suggestion = await worker.fetch(`/api/search-suggestions?q=${q}`, {
      headers: { Cookie: sessionCookie('search-external-session') },
    })
    expect(suggestion.status).toBe(200)
    expect(await suggestion.json()).toMatchObject({ files: [{ id }] })
  }
  // Actual Workers crypto must seal and authenticate both cursor and open tokens.
  const headers = { Cookie: sessionCookie('search-external-session') }
  const firstResponse = await worker.fetch('/api/search?pageSize=1', {
    headers,
  })
  expect(firstResponse.status, await firstResponse.clone().text()).toBe(200)
  const first = await firstResponse.json<{
    searchLogId: string
    nextCursor: string
    items: Array<{ id: string; receipt: string }>
  }>()
  expect(first.items).toMatchObject([{ id: 'external-body' }])
  expect(first.nextCursor).toEqual(expect.any(String))
  const secondResponse = await worker.fetch(
    `/api/search?pageSize=1&cursor=${encodeURIComponent(first.nextCursor)}`,
    { headers },
  )
  expect(secondResponse.status, await secondResponse.clone().text()).toBe(200)
  expect(await secondResponse.json()).toMatchObject({
    searchLogId: first.searchLogId,
    items: [{ id: 'external-title', rank: 2 }],
    nextCursor: null,
  })
  const opened = await worker.fetch(
    `http://localhost/api/search-logs/${first.searchLogId}/opens`,
    {
      method: 'POST',
      headers: {
        ...headers,
        Origin: 'http://localhost',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ receipt: first.items[0].receipt }),
    },
  )
  expect(opened.status, await opened.clone().text()).toBe(204)
  const logs = await worker.fetch('/api/search-logs', { headers })
  expect(await logs.json()).toMatchObject({
    searches: expect.arrayContaining([
      expect.objectContaining({
        id: first.searchLogId,
        opens: [
          {
            shareableId: 'external-body',
            rank: 1,
            openedAt: expect.any(String),
          },
        ],
      }),
    ]),
  })
})

test('workspace search SQL restricts and recomputes read-only rankings and requires whole boundary tokens', async () => {
  const probe = searchProbe(`sql-search-${crypto.randomUUID()}`)
  await probe.seedDocuments([
    {
      id: 'boundary-kana',
      title: 'Control',
      chunks: [{ body: 'エンジニア募集' }],
    },
    {
      id: 'false',
      title: 'Control',
      chunks: [{ body: 'a alpha' }, { body: 'beta b' }],
    },
    {
      id: 'true',
      title: 'Control',
      chunks: [{ body: 'filler a' }, { body: 'b filler' }],
    },
    {
      id: 'katakana',
      title: 'Control',
      chunks: [{ body: 'フロントエンドエンジニアの募集' }],
    },
    ...Array.from({ length: 2100 }, (_, i) => ({
      id: `noise-${i}`,
      title: 'a b',
      chunks: [{ body: 'a b' }],
    })),
  ])
  const before = await probe.queryState()
  const limited = await probe.search({
    query: 'a b',
    maxResults: 65,
    limit: 64,
  })
  expect(limited).toEqual(await probe.search({ query: 'a b', limit: 64 }))
  const nextLimited = await probe.search({
    query: 'a b',
    maxResults: 129,
    limit: 64,
    cursor: limited.nextCursor!,
  })
  expect(nextLimited).toEqual(
    await probe.search({
      query: 'a b',
      limit: 64,
      cursor: limited.nextCursor!,
    }),
  )
  expect(await probe.queryState()).toEqual(before)
  const criteria = { query: 'a b', allowedIds: ['false', 'true'], limit: 1 }
  const first = await probe.search(criteria)
  expect(first.items).toEqual([
    expect.objectContaining({ id: 'true', tier: 'phrase', rank: 1 }),
  ])
  expect(await probe.search({ ...criteria, maxResults: 2 })).toEqual(first)
  const state = await probe.queryState()
  expect(state).toEqual(before)
  const second = await probe.search({ ...criteria, cursor: first.nextCursor! })
  expect(second.items).toEqual([
    expect.objectContaining({ id: 'false', tier: 'all', rank: 2 }),
  ])
  expect(await probe.queryState()).toEqual(state)
  expect((await probe.search({ ...criteria, limit: 10 })).items).toEqual([
    ...first.items,
    ...second.items,
  ])
  expect(
    (await probe.search({ query: 'フロントエンドエンジ' })).items.map(
      (row) => row.id,
    ),
  ).toEqual(['katakana'])
  expect(
    (await probe.search({ query: 'エンジ' })).items.map((row) => row.id).sort(),
  ).toEqual(['boundary-kana', 'katakana'])
  expect((await probe.search({ query: 'バックエンドエンジ' })).items).toEqual(
    [],
  )
  expect((await probe.search({ query: 'エンジニア 募集' })).items).toEqual([
    expect.objectContaining({ id: 'boundary-kana', tier: 'phrase' }),
    expect.objectContaining({ id: 'katakana', tier: 'all' }),
  ])
  expect(
    await probe.details({ query: 'フロントエンドエンジニア' }, ['katakana']),
  ).toEqual([
    {
      id: 'katakana',
      path: 'index.html',
      excerpt: 'フロントエンドエンジニアの募集',
      hasBody: true,
      matchedKeywords: expect.arrayContaining([
        expect.stringContaining('エンジニア'),
      ]),
    },
  ])
  expect(await probe.queryState()).toEqual(before)
  await probe.seedDocuments([
    {
      id: 'true',
      generation: 'replacement',
      title: 'Unrelated',
      chunks: [{ body: 'unrelated' }],
    },
  ])
  expect((await probe.search(criteria)).items).toEqual([
    expect.objectContaining({ id: 'false', tier: 'all', rank: 1 }),
  ])
  const left = Array.from({ length: 40 }, (_, i) => `term${i.toString(36)}`)
  const whole = [...left, 'rightword'].join(' ')
  expect(whole.length).toBeLessThanOrEqual(500)
  await probe.seedDocuments([
    {
      id: 'long-seam',
      title: 'Boundary',
      chunks: [{ body: left.join(' ') }, { body: 'rightword' }],
    },
    { id: 'inline', title: 'Inline', chunks: [{ body: whole }] },
  ])
  expect(
    (await probe.search({ query: whole })).items
      .map(({ id, tier }) => ({ id, tier }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  ).toEqual([
    { id: 'inline', tier: 'phrase' },
    { id: 'long-seam', tier: 'all' },
  ])
  expect(
    (
      await probe.search({ query: [...left.slice(-32), 'rightword'].join(' ') })
    ).items
      .map(({ id, tier }) => ({ id, tier }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  ).toEqual([
    { id: 'inline', tier: 'phrase' },
    { id: 'long-seam', tier: 'phrase' },
  ])
})

test('previous-format construction leaves segmented FTS untouched with constant writes', async () => {
  const writes: number[] = []
  for (const count of [1, 1000]) {
    const workspace = `upgrade-${crypto.randomUUID()}`
    const probe = searchProbe(workspace)
    const index = await worker.getDurableObjectStorage(
      'WORKSPACE_SEARCH_INDEX',
      { name: `${workspace}:0@apac-ne` },
    )
    await probe.seedDocuments(
      Array.from({ length: count }, (_, i) => ({
        id: `old-${i}`,
        title: 'Control',
        chunks: [{ body: 'フロントエンドエンジニア' }],
      })),
    )
    await index.exec('DROP TABLE search_runs')
    await index.exec('UPDATE active SET format=7')
    const schema = await index.exec(
      "SELECT sql FROM sqlite_master WHERE name='search'",
    )
    await worker.evictDurableObject('WORKSPACE_SEARCH_INDEX', {
      name: `${workspace}:0@apac-ne`,
    })
    writes.push((await probe.queryState()).constructorChanges)
    expect(
      await index.exec("SELECT sql FROM sqlite_master WHERE name='search'"),
    ).toEqual(schema)
    expect(await index.exec('SELECT count(*) AS n FROM search_runs')).toEqual([
      { n: 0 },
    ])
    expect((await probe.search({ query: 'エンジ' })).items).toHaveLength(count)
    expect(
      (await probe.search({ query: 'フロントエンドエンジ' })).items,
    ).toEqual([])
  }
  expect(writes[0]).toBeLessThan(30)
  expect(writes[1]).toBe(writes[0])
})

test('allowed-ID sets above 125000 preserve selective recall and remain write-free', async () => {
  const probe = searchProbe(`allowed-${crypto.randomUUID()}`)
  await probe.seedDocuments([
    { id: 'visible', title: 'Needle', chunks: [{ body: 'needle' }] },
    { id: 'denied', title: 'Needle', chunks: [{ body: 'needle' }] },
  ])
  const workspace = `search-benchmark-${crypto.randomUUID()}`
  const ids = Array.from({ length: 130_000 }, (_, i) => `${workspace}-${i}`)
  ids.push('visible')
  expect(
    new TextEncoder().encode(JSON.stringify(ids)).byteLength,
  ).toBeGreaterThan(5 * 1024 * 1024)
  const before = await probe.queryState()
  expect(
    (await probe.search({ query: 'needle', allowedIds: ids })).items,
  ).toEqual([expect.objectContaining({ id: 'visible' })])
  expect(
    await probe.searchResult({
      query: 'needle',
      allowedIds: Array.from({ length: 125_001 }, () => 'x').concat('visible'),
    }),
  ).toMatchObject({ items: [{ id: 'visible' }], nextCursor: null })
  expect(await probe.queryState()).toEqual(before)
})

test('allowed-ID completion pages a ranking beyond a candidate page', async () => {
  const probe = searchProbe(`complete-${crypto.randomUUID()}`)
  const ids = Array.from({ length: 2101 }, (_, i) => `complete-${i}`)
  await probe.seedDocuments(
    ids.map((id) => ({ id, title: 'Complete', chunks: [{ body: 'needle' }] })),
  )
  const criteria = { query: 'needle', allowedIds: ids }
  const first = await probe.search(criteria)
  const second = await probe.search({ ...criteria, cursor: first.nextCursor! })
  const complete = [...first.items, ...second.items]
  expect(first.items).toHaveLength(2000)
  expect(complete).toHaveLength(ids.length)
  expect(complete.map((row) => row.id).sort()).toEqual([...ids].sort())
  expect(second.nextCursor).toBeNull()
  expect(JSON.stringify(complete)).not.toMatch(/score|bm25/)
})

test('workspace search bounds each page group and counts active documents only on request', async () => {
  const probe = searchProbe(`group-bound-${crypto.randomUUID()}`)
  const documents = Array.from({ length: 3001 }, (_, i) => ({
    id: `group-${i}`,
    title: i < 2001 ? `Alpha ${i}` : `Beta ${i}`,
    chunks: [{ body: 'needle' }],
  }))
  await probe.seedDocuments(documents)
  const criteria = { query: 'needle' }
  const first = await probe.search({
    ...criteria,
    includeActiveDocumentCount: true,
  })
  expect(first.activeDocumentCount).toBe(3001)
  expect(
    await probe.search({ ...criteria, cursor: first.nextCursor! }),
  ).not.toHaveProperty('activeDocumentCount')
  const groups = await probe.groupMembers(criteria, ['alpha ', 'beta '])
  expect(groups.items).toHaveLength(3000)
  expect(
    groups.items.filter((row) => Number(row.id.slice(6)) < 2001),
  ).toHaveLength(2000)
  expect(groups.incompleteGroupKeys).toEqual(['alpha '])
  const tail = await probe.groupMembers({ ...criteria, cursor: 2000 }, [
    'alpha ',
  ])
  expect(tail.items).toHaveLength(1)
  expect(tail.incompleteGroupKeys).toEqual([])
  expect(groups.nextCursor).toBeNull()
  expect(groups).not.toHaveProperty('activeDocumentCount')
})

// Actual production search requests, after setup, against the same sparse actor/workspace.
// The large fixture includes 99,999 stronger private title matches ahead of a body-only grant.
test('caller visibility bounds real D1 reads at 100,000 files with a failing bypass control', async () => {
  const workspace = `visibility-${crypto.randomUUID()}`
  type Measurement = {
    rowsRead: number
    rowsWritten: number
    statements: number
    indexStatements: number
    liveCandidates: number
    method: string
    result: {
      items: Array<{ id: string; rank: number; groupSize: number }>
      total: { value: number; relation: string }
    }
  }
  const invoke = async <T = Measurement>(
    action: string,
    extra: Record<string, unknown> = {},
  ) => {
    const response = await worker.fetch('/__test/search-index', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, workspace, ...extra }),
    })
    expect(response.status, await response.clone().text()).toBe(200)
    return response.json() as Promise<T>
  }
  expect(await invoke('seedVisibilitySearch', { size: 64 })).toMatchObject({
    fileCount: 64,
    indexedFiles: 64,
    policyRows: 64,
  })
  const small = await invoke('measureVisibilitySearch')
  const smallBypass = await invoke('measureVisibilitySearch', { bypass: true })
  expect(
    await invoke('seedVisibilitySearch', { size: 100_000, offset: 64 }),
  ).toMatchObject({
    fileCount: 100_000,
    indexedFiles: 100_000,
    policyRows: 100_000,
  })
  const large = await invoke('measureVisibilitySearch')
  const largeBypass = await invoke('measureVisibilitySearch', { bypass: true })
  const healthy = (measurement: Measurement) => {
    expect(measurement.result.items).toMatchObject([
      { id: `${workspace}-0`, rank: 1, groupSize: 1 },
    ])
    expect(measurement.result.total).toEqual({ value: 1, relation: 'eq' })
    expect(measurement.liveCandidates).toBe(1)
    expect(measurement.method).toBe('candidates')
    expect(measurement.statements).toBeGreaterThan(0)
    expect(measurement.rowsWritten).toBeGreaterThan(0)
  }
  healthy(small)
  healthy(large)
  healthy(smallBypass)
  expect(small.indexStatements).toBeGreaterThan(0)
  expect(large.indexStatements).toBe(small.indexStatements)
  expect(largeBypass.indexStatements).toBe(0)
  const bound = small.rowsRead + Math.max(100, small.rowsRead * 0.05)
  expect(large.rowsRead).toBeLessThanOrEqual(bound)
  const bypassBound =
    smallBypass.rowsRead + Math.max(100, smallBypass.rowsRead * 0.05)
  expect(
    largeBypass.rowsRead > bypassBound ||
      !largeBypass.result.items.some((row) => row.id === `${workspace}-0`),
  ).toBe(true)
  expect(largeBypass.result.total.relation).toBe('gte')
  console.info(
    'search_visibility_d1_witness',
    JSON.stringify({ small, large, smallBypass, largeBypass }),
  )
}, 120_000)

test('caller policy preserves the allowed-ID ranking and group oracle, with conservative old rows', async () => {
  const workspace = `visibility-rank-${crypto.randomUUID()}`
  const probe = searchProbe(workspace)
  await probe.seedDocuments([
    {
      id: 'visible-a',
      title: 'Alpha 1',
      chunks: [{ body: 'alpha partner' }],
      policy: { owner: 'reader', container: 'home', visibility: 'private' },
    },
    {
      id: 'visible-b',
      title: 'Alpha 2',
      chunks: [{ body: 'alpha' }],
      policy: { owner: 'reader', container: 'home', visibility: 'private' },
    },
    {
      id: 'hidden',
      title: 'Alpha',
      chunks: [{ body: 'alpha partner' }],
      policy: { owner: 'other', container: 'home', visibility: 'private' },
    },
  ])
  const visibility: NonNullable<IndexSearchInput['visibility']> = {
    protocol: 2,
    actor: 'reader',
    ownWorkspace: true,
    teamAdmin: false,
    identity: true,
    grants: [],
    defaults: [],
    recency: [],
    now: '2026-09-15T00:00:00.000Z',
  }
  for (const any of [false, true])
    for (const sort of ['relevance', 'newest'] as const) {
      const request = { query: 'alpha partner', any, sort }
      const actual = await probe.search({ ...request, visibility })
      const oracle = await probe.search({
        ...request,
        allowedIds: ['visible-a', 'visible-b'],
      })
      expect(actual.items).toEqual(oracle.items)
      expect(actual.nextCursor).toBe(oracle.nextCursor)
      const groups = await probe.groupMembers({ ...request, visibility }, [
        'alpha ',
      ])
      const groupOracle = await probe.groupMembers(
        { ...request, allowedIds: ['visible-a', 'visible-b'] },
        ['alpha '],
      )
      expect(groups.items).toEqual(groupOracle.items)
      expect(groups.incompleteGroupKeys).toEqual(
        groupOracle.incompleteGroupKeys,
      )
    }
  const storage = await worker.getDurableObjectStorage(
    'WORKSPACE_SEARCH_INDEX',
    { name: `${workspace}:0@apac-ne` },
  )
  await storage.exec("DELETE FROM file_policy WHERE id='hidden'")
  expect(
    (await probe.search({ query: 'alpha', visibility })).items.map((r) => r.id),
  ).toContain('hidden')
  expect(
    await probe.searchResult({
      query: 'alpha',
      visibility: { ...visibility, protocol: 3 as 2 },
    }),
  ).toEqual({ error: { code: 'search_capacity_exceeded' } })
})

test('stale restrictive workspace policy reports lower bounds until dispatch, with a live denied control', async () => {
  const workspace = `pending-policy-${crypto.randomUUID()}`
  const env = await worker.getEnv()
  const invoke = async (
    action: string,
    extra: Record<string, unknown> = {},
  ) => {
    const response = await worker.fetch('/__test/search-index', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, workspace, ...extra }),
    })
    expect(response.status, await response.clone().text()).toBe(200)
    return response.json<{
      result: {
        items: Array<{ id: string }>
        total: { value: number; relation: string }
      }
    }>()
  }
  await invoke('seedVisibilitySearch', { size: 2 })
  const probe = searchProbe(workspace)
  await probe.ensureSchema()
  const storage = await worker.getDurableObjectStorage(
    'WORKSPACE_SEARCH_INDEX',
    { name: `${workspace}:0@apac-ne` },
  )
  await env.DB.batch([
    env.DB.prepare('DELETE FROM shareable_grants WHERE shareable_id=?').bind(
      `${workspace}-0`,
    ),
    env.DB.prepare("UPDATE shareables SET visibility='link' WHERE id=?").bind(
      `${workspace}-0`,
    ),
    env.DB.prepare(
      'UPDATE workspaces SET link_sharing_enabled=0 WHERE id=?',
    ).bind(workspace),
    env.DB.prepare(
      'INSERT INTO shareable_viewer_recency(shareable_id,viewer_user_id,first_viewed_at,last_viewed_at) VALUES(?,?,?,?)',
    ).bind(
      `${workspace}-0`,
      `${workspace}-actor`,
      '2026-09-15T00:00:00.000Z',
      '2026-09-15T00:00:00.000Z',
    ),
    env.DB.prepare(
      'UPDATE search_index_workspace_rebuilds SET completed=1 WHERE workspace_id=?',
    ).bind(workspace),
  ])
  // Synthetic complete local state, including a deliberately permissive denied control.
  await storage.exec(
    'UPDATE state SET dirty=0,scanned_format=?',
    INDEX_FORMAT_VERSION,
  )
  await storage.exec(
    "UPDATE file_policy SET visibility='workspace' WHERE id=?",
    `${workspace}-1`,
  )
  await storage.exec(
    "UPDATE file_policy SET visibility='link' WHERE id=?",
    `${workspace}-0`,
  )
  await storage.exec('UPDATE workspace_policy SET links=0')
  await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM search_index_changes WHERE workspace_id=?',
    ).bind(workspace),
    env.DB.prepare(
      'DELETE FROM search_index_policy_changes WHERE workspace_id=?',
    ).bind(workspace),
  ])
  expect((await invoke('measureVisibilitySearch')).result).toMatchObject({
    items: [],
    total: { value: 0, relation: 'eq' },
  })
  // Real D1 policy mutation: the local restrictive policy cannot emit the newly eligible file yet.
  await env.DB.prepare(
    'UPDATE workspaces SET link_sharing_enabled=1 WHERE id=?',
  )
    .bind(workspace)
    .run()
  const readState = await probe.queryState()
  expect((await invoke('measureVisibilitySearch')).result).toMatchObject({
    items: [],
    total: { value: 0, relation: 'gte' },
  })
  expect(await probe.queryState()).toEqual(readState)
  // Run the actual dispatcher, then separately exercise its durable handoff/replay gap.
  await probe.resume()
  expect((await invoke('measureVisibilitySearch')).result).toMatchObject({
    items: [{ id: `${workspace}-0` }],
    total: { value: 1, relation: 'eq' },
  })
  await storage.exec('UPDATE workspace_policy SET links=0')
  await env.DB.prepare(
    'UPDATE workspaces SET link_sharing_enabled=0 WHERE id=?',
  )
    .bind(workspace)
    .run()
  await env.DB.prepare(
    'UPDATE workspaces SET link_sharing_enabled=1 WHERE id=?',
  )
    .bind(workspace)
    .run()
  const queued = await env.DB.prepare(
    'SELECT id FROM search_index_policy_changes WHERE workspace_id=?',
  )
    .bind(workspace)
    .first<{ id: number }>()
  expect(queued).not.toBeNull()
  // Exercise the persisted handoff before exact-ID acknowledgement and its replay.
  await storage.exec(
    "INSERT INTO policy_pending(kind,key) VALUES('workspace',?)",
    workspace,
  )
  await env.DB.prepare('DELETE FROM search_index_policy_changes WHERE id=?')
    .bind(queued!.id)
    .run()
  expect((await invoke('measureVisibilitySearch')).result).toMatchObject({
    items: [],
    total: { value: 0, relation: 'gte' },
  })
  await probe.resume()
  const settled = (await invoke('measureVisibilitySearch')).result
  expect(settled).toMatchObject({
    items: [{ id: `${workspace}-0` }],
    total: { value: 1, relation: 'eq' },
  })
  expect(JSON.stringify(settled)).not.toContain(`${workspace}-1`)
})
