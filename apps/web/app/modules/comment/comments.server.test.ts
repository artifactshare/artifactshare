import { writtenActivities } from '~/test/activity-fixtures'
import { d1DatabaseFor } from '~/lib/d1-database-registry.server'
import {
  artifactSupportsComments,
  renderTypeFromKind,
} from '~/lib/artifact-type'
import type { ArtifactKind } from '~/lib/shareable-types'
import { messageCursor } from '~/lib/comment-cursor'
import { loadMessageWindow } from './comment-message-window.server'
import {
  admitCommentPost,
  commentInsertFailure,
} from './comment-post-admission.server'
import { createTextAnchorEngine } from '@artifactshare/viewer-kit/reporter/anchor-engine'
import { Window } from 'happy-dom'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Kysely } from 'kysely'
import { createD1BatchDbMock, createD1BatchFixture } from '~/test/d1-batch-mock'
import { toAgentCommentThread } from '~/services/artifact/artifact-readback.server'
import type { SessionUser } from '~/lib/user'
import type { DB } from '~/types/db'
import {
  changeComment,
  COMMENT_THREAD_LIST_LIMIT,
  createCommentThread,
  deleteCommentThread,
  replyToCommentThread,
  postArtifactComment,
} from './comments.server'
import {
  buildQuoteAnchor,
  storeAnchorResolutions,
} from './comment-anchors.server'
import { loadCommentAccess } from './comment-access.server'
import {
  loadCommentThreads,
  loadCommentThreadPage,
  latestOtherCommentCreatedAt,
} from './comment-threads.server'

const sqliteRef = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
  failNextBatch: false,
  afterNextBatch: null as (() => void) | null,
  bucketText: '<p>Updated body keeps the selected words here.</p>',
  failBucketGet: false,
  bucketGetCount: 0,
  liveNotifications: [] as Array<{
    shareableId: string
    originMutationId: string | undefined
    originUserId: string | undefined
  }>,
  failLiveNotify: false,
}))

vi.mock('cloudflare:workers', () => ({
  env: {
    DB: createD1BatchDbMock({ sqlite: sqliteRef }),
    BUCKET: {
      get: vi.fn(async () => {
        sqliteRef.bucketGetCount += 1
        if (sqliteRef.failBucketGet) throw new Error('R2 unavailable')
        return {
          body: null,
          text: async () => sqliteRef.bucketText,
          httpMetadata: { contentType: 'text/html; charset=utf-8' },
          size: 52,
          uploaded: new Date('2026-05-29T00:00:00.000Z'),
        }
      }),
    },
    ARTIFACT_LIVE: {
      getByName: (name: string) => ({
        notifyCommentsChanged: async (
          originMutationId?: string,
          originUserId?: string,
        ) => {
          sqliteRef.liveNotifications.push({
            shareableId: name,
            originMutationId,
            originUserId,
          })
          if (sqliteRef.failLiveNotify) {
            throw new Error('live room unavailable')
          }
        },
      }),
    },
  },
}))

describe('comments server', () => {
  let fixture: ReturnType<typeof createD1BatchFixture>

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-29T00:00:00.000Z'))
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.bucketText = '<p>Updated body keeps the selected words here.</p>'
    sqliteRef.failBucketGet = false
    sqliteRef.bucketGetCount = 0
    sqliteRef.liveNotifications = []
    sqliteRef.failLiveNotify = false
    await seedShareable(fixture.db)
  })

  afterEach(async () => {
    await fixture.db.destroy()
    sqliteRef.current = null
    sqliteRef.failNextBatch = false
    sqliteRef.bucketText = '<p>Updated body keeps the selected words here.</p>'
    sqliteRef.failBucketGet = false
    sqliteRef.bucketGetCount = 0
    sqliteRef.liveNotifications = []
    sqliteRef.failLiveNotify = false
    vi.useRealTimers()
  })

  test('returns the latest other-author message regardless of thread state or window', async () => {
    const viewerAccess = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const ownerAccess = await loadCommentAccess(fixture.db, ownerUser, 's1')
    await createCommentThread(fixture.db, viewerAccess!, viewerUser, 'Viewer')
    vi.setSystemTime(new Date('2026-05-29T00:10:00.000Z'))
    const latest = await createCommentThread(
      fixture.db,
      ownerAccess!,
      ownerUser,
      'Owner latest',
    )
    await changeComment(fixture.db, ownerAccess!, ownerUser, {
      kind: 'update',
      threadId: latest.kind === 'ok' ? latest.threadId : '',
      resolved: true,
    })
    vi.setSystemTime(new Date('2026-05-29T00:20:00.000Z'))
    await createCommentThread(
      fixture.db,
      viewerAccess!,
      viewerUser,
      'Viewer latest',
    )
    expect(
      await latestOtherCommentCreatedAt(fixture.db, 's1', viewerUser.id),
    ).toBe('2026-05-29T00:10:00.000Z')
  })

  test('a post sent again with the same client mutation id returns the saved comment', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const retry = { clientMutationId: 'retry-create' }
    const first = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'Once',
      null,
      retry,
    )
    const again = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'Once',
      null,
      retry,
    )
    expect(first.kind).toBe('ok')
    expect(again.kind === 'ok' && again.threadId).toBe(
      first.kind === 'ok' && first.threadId,
    )

    const threadId = first.kind === 'ok' ? first.threadId : ''
    vi.setSystemTime(new Date('2026-05-29T00:05:00.000Z'))
    const replyRetry = { clientMutationId: 'retry-reply' }
    for (let attempt = 0; attempt < 2; attempt += 1)
      expect(
        (
          await replyToCommentThread(
            fixture.db,
            access!,
            viewerUser,
            threadId,
            'Reply once',
            replyRetry,
          )
        ).kind,
      ).toBe('ok')

    const threads = await loadCommentThreads(fixture.db, access!, viewerUser)
    expect(threads).toHaveLength(1)
    expect(threads[0]?.messages.map((message) => message.body)).toEqual([
      'Once',
      'Reply once',
    ])
  })

  test('creates artifact-level thread and appends replies', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    expect(access).not.toBeNull()

    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      ' First comment ',
    )
    expect(created.kind).toBe('ok')
    expect(
      created.kind === 'ok' ? created.threads[0]?.messages[0]?.body : '',
    ).toBe('First comment')

    vi.setSystemTime(new Date('2026-05-29T00:05:00.000Z'))
    const threadId = created.kind === 'ok' ? created.threads[0]!.id : ''
    const replied = await replyToCommentThread(
      fixture.db,
      access!,
      ownerUser,
      threadId,
      'Reply',
    )
    expect(replied.kind).toBe('ok')

    const threads = await loadCommentThreads(fixture.db, access!, viewerUser)
    expect(threads).toHaveLength(1)
    expect(threads[0]?.messages.map((message) => message.body)).toEqual([
      'First comment',
      'Reply',
    ])
    expect(threads[0]?.updatedAt).toBe('2026-05-29T00:05:00.000Z')

    const events = await writtenActivities(fixture.db)
      .selectAll()
      .orderBy('created_at', 'asc')
      .execute()
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      type: 'comment_posted',
      shareable_id: 's1',
      actor_user_id: viewerUser.id,
    })
    expect(events[1]).toMatchObject({
      type: 'comment_posted',
      shareable_id: 's1',
      actor_user_id: ownerUser.id,
    })
    const messageIds = threads[0]!.messages.map((message) => message.id)
    expect(events.map((event) => event.subject_id)).toEqual(messageIds)
  })

  test.each([
    ['pdf', 'report.pdf'],
    ['video', 'demo.mp4'],
  ] as const)(
    '%s artifacts accept overall comments but reject text anchors',
    async (kind, name) => {
      await fixture.db
        .updateTable('shareables')
        .set({ artifact_kind: kind, name })
        .where('id', '=', 's1')
        .execute()
      await fixture.db
        .updateTable('versions')
        .set({
          artifact_kind: kind,
          entrypoint_path: `/${name}`,
          r2_key: `artifacts/s1/v1/original.${name.split('.')[1]}`,
        })
        .where('id', '=', 'v1')
        .execute()
      const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
      expect(access.artifactKind).toBe(kind)
      // The viewer offers its whole-artifact comment entry for this kind.
      expect(
        artifactSupportsComments(
          renderTypeFromKind(access.artifactKind as ArtifactKind),
        ),
      ).toBe(true)

      const created = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Overall note',
      )
      expect(created.kind).toBe('ok')
      const threads = await loadCommentThreads(fixture.db, access, viewerUser)
      expect(threads.map((thread) => thread.messages[0]?.body)).toEqual([
        'Overall note',
      ])

      expect(
        await createCommentThread(
          fixture.db,
          access,
          viewerUser,
          'Anchored',
          selector,
        ),
      ).toEqual({ kind: 'invalid-anchor' })
      expect(
        await buildQuoteAnchor(access, {
          quote: 'words',
          before: '',
          after: '',
        }),
      ).toEqual({ kind: 'unsupported' })
      expect(sqliteRef.bucketGetCount).toBe(0)
    },
  )

  test('notifies the live room after successful comment changes', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    expect(access).not.toBeNull()

    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First',
      null,
      { originMutationId: 'mutation-1', originUserId: viewerUser.id },
    )
    expect(created.kind).toBe('ok')
    const replied = await replyToCommentThread(
      fixture.db,
      access!,
      viewerUser,
      created.kind === 'ok' ? created.threadId : '',
      'Reply',
    )
    expect(replied.kind).toBe('ok')

    expect(sqliteRef.liveNotifications).toEqual([
      {
        shareableId: 's1',
        originMutationId: 'mutation-1',
        originUserId: viewerUser.id,
      },
      {
        shareableId: 's1',
        originMutationId: undefined,
        originUserId: undefined,
      },
    ])
  })

  test('keeps comment changes successful when live notification fails', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    expect(access).not.toBeNull()
    sqliteRef.failLiveNotify = true

    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First',
    )

    expect(created.kind).toBe('ok')
    expect(sqliteRef.liveNotifications).toEqual([
      {
        shareableId: 's1',
        originMutationId: undefined,
        originUserId: undefined,
      },
    ])
  })

  const selector = {
    selectorFormat: 'normalized-v1' as const,
    versionId: 'v1',
    quotedText: 'selected words',
    prefixText: 'the ',
    suffixText: ' here',
    textStart: 24,
    textEnd: 38,
    textHash: 'a'.repeat(64),
    ambiguousAtCreation: false,
    cssPath: null,
  }
  const frameToken = 'b'.repeat(64)

  async function addVersion(id: string, minute: number) {
    await fixture.db
      .insertInto('versions')
      .values({
        id,
        shareable_id: 's1',
        artifact_kind: 'html_page',
        status: 'published',
        entrypoint_path: '/artifact.html',
        r2_key: `ws1/s1/${id}/artifact.html`,
        size_bytes: 100,
        sha256: id,
        created_by_id: ownerUser.id,
        created_at: `2026-05-29T00:0${minute}:00.000Z`,
        published_at: null,
      })
      .execute()
    await fixture.db
      .updateTable('shareables')
      .set({ current_version_id: id })
      .where('id', '=', 's1')
      .execute()
    return (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
  }

  test('keeps modern and legacy selectors unchecked without reading artifact text', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    for (const legacy of [false, true]) {
      const created = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Check',
        selector,
      )
      expect(created.kind).toBe('ok')
      if (created.kind !== 'ok') throw new Error('creation failed')
      if (legacy)
        await fixture.db
          .updateTable('comment_anchors')
          .set({
            selector_format: null,
            text_hash: null,
            ambiguous_at_creation: null,
          })
          .where('thread_id', '=', created.threadId)
          .execute()
      const threads = await loadCommentThreads(fixture.db, access, viewerUser)
      expect(
        threads.find((t) => t.id === created.threadId)?.subject,
      ).toMatchObject({
        kind: 'text',
        state: 'orphaned',
        positionState: 'unchecked',
        quotedText: selector.quotedText,
      })
    }
    sqliteRef.failBucketGet = true
    await loadCommentThreads(fixture.db, access, viewerUser)
    expect(sqliteRef.bucketGetCount).toBe(0)
  })

  test('loads resolution results in one bounded query and joins write targets once', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const ids: string[] = []
    for (let i = 0; i < 3; i++) {
      const created = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Check',
        selector,
      )
      if (created.kind !== 'ok') throw new Error('creation failed')
      ids.push(created.threadId)
    }
    const prepare = vi.spyOn(fixture.sqlite, 'prepare')
    try {
      await loadCommentThreads(fixture.db, access, viewerUser)
      const reads = prepare.mock.calls
        .map(([query]) => query)
        .filter(
          (query) =>
            query.startsWith('select') &&
            query.includes('from "comment_anchor_results"'),
        )
      expect(reads).toHaveLength(1)
      expect(reads[0]).toContain('"anchor_id" in (?, ?, ?)')
      expect((reads[0]!.match(/\?/g) ?? []).length).toBeLessThanOrEqual(100)
      prepare.mockClear()
      expect(
        await storeAnchorResolutions(fixture.db, access, {
          versionId: 'v1',
          targetPath: '/artifact.html',
          frameToken,
          generation: 1,
          results: ids.map((threadId) => ({
            threadId,
            state: 'attached',
            textStart: 24,
            textEnd: 38,
            textHash: selector.textHash,
          })),
        }),
      ).toBe(true)
      const targets = prepare.mock.calls
        .map(([query]) => query)
        .filter(
          (query) =>
            query.startsWith('select') &&
            query.includes('from "comment_anchors"'),
        )
      expect(targets).toHaveLength(1)
      expect(targets[0]).toContain('"thread_id" in (?, ?, ?)')
    } finally {
      prepare.mockRestore()
    }
  })

  test('modern metadata cannot bypass validation by omitting the format', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    expect(
      await createCommentThread(fixture.db, access, viewerUser, 'Check', {
        ...selector,
        selectorFormat: undefined,
      }),
    ).toEqual({ kind: 'invalid-anchor' })
    expect(
      await fixture.db.selectFrom('comment_threads').selectAll().execute(),
    ).toEqual([])
  })

  test.each([
    undefined,
    null,
    1,
    [],
    {},
    { headings: 'bad', block_text: '' },
    { headings: [1], block_text: '' },
    { headings: Array(7).fill('a'), block_text: '' },
    { headings: ['a'.repeat(121)], block_text: '' },
    { headings: [], block_text: 1 },
    { headings: [], block_text: 'a'.repeat(601) },
  ])(
    'drops invalid optional locus without rejecting the comment: %j',
    async (locus) => {
      const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
      const created = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Check',
        {
          ...selector,
          locus: locus as never,
        },
      )
      expect(created.kind).toBe('ok')
      const [thread] = await loadCommentThreads(fixture.db, access, viewerUser)
      expect(thread!.subject).not.toHaveProperty('locus')
      expect(toAgentCommentThread(thread!).anchor).not.toHaveProperty('locus')
      const row = await fixture.db
        .selectFrom('comment_anchors')
        .selectAll()
        .executeTakeFirstOrThrow()
      expect(row.locus_headings).toBeNull()
      expect(row.locus_block_text).toBeNull()
    },
  )

  test('persists bounded creation locus and returns it through agent readback', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const locus = {
      headings: Array(6).fill('a'.repeat(120)),
      block_text: 'b'.repeat(600),
    }
    expect(
      (
        await createCommentThread(fixture.db, access, viewerUser, 'Check', {
          ...selector,
          locus,
        })
      ).kind,
    ).toBe('ok')
    const [thread] = await loadCommentThreads(fixture.db, access, viewerUser)
    expect(thread!.subject).toMatchObject({ locus })
    expect(toAgentCommentThread(thread!).anchor).toMatchObject({ locus })
    const row = await fixture.db
      .selectFrom('comment_anchors')
      .selectAll()
      .executeTakeFirstOrThrow()
    expect(JSON.parse(row.locus_headings!)).toEqual(locus.headings)
    expect(row.locus_block_text).toBe(locus.block_text)
    await fixture.db
      .updateTable('comment_anchors')
      .set({ locus_headings: 'invalid JSON' })
      .execute()
    const [invalidStored] = await loadCommentThreads(
      fixture.db,
      access,
      viewerUser,
    )
    expect(toAgentCommentThread(invalidStored!).anchor).not.toHaveProperty(
      'locus',
    )
  })

  test('agent quote creation never accepts caller-supplied locus', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const created = await createCommentThread(
      fixture.db,
      access,
      viewerUser,
      'Check',
      {
        selectorFormat: 'quote-v1',
        quotedText: 'word',
        prefixText: '',
        suffixText: '',
        textStart: null,
        textEnd: null,
        cssPath: null,
        locus: { headings: ['Untrusted'], block_text: 'word' },
      },
    )
    expect(created.kind).toBe('ok')
    const [thread] = await loadCommentThreads(fixture.db, access, viewerUser)
    expect(toAgentCommentThread(thread!).anchor).not.toHaveProperty('locus')
  })

  test('old viewer payloads create legacy selectors whose offsets remain untrusted', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const anchor = {
      quotedText: 'selected words',
      prefixText: 'the',
      suffixText: 'here',
      textStart: 999,
      textEnd: 1000,
      cssPath: null,
    }
    expect(
      (
        await createCommentThread(
          fixture.db,
          access,
          viewerUser,
          'Check',
          anchor,
        )
      ).kind,
    ).toBe('ok')
    const subject = (
      await loadCommentThreads(fixture.db, access, viewerUser)
    )[0]!.subject
    expect(subject).toMatchObject({
      selectorFormat: null,
      positionState: 'unchecked',
      textStart: null,
      textEnd: null,
    })
    const row = await fixture.db
      .selectFrom('comment_anchors')
      .selectAll()
      .executeTakeFirstOrThrow()
    expect(row).toMatchObject({
      selector_format: null,
      quoted_text: anchor.quotedText,
      prefix_text: 'the',
      suffix_text: 'here',
    })
    if (subject.kind !== 'text') throw new Error('Expected text subject')
    const loadedTextSelector = subject
    function resolve(text: string) {
      const window = new Window()
      try {
        const root = window.document.createElement('p')
        root.textContent = text
        return createTextAnchorEngine(root as unknown as Element).resolve(
          loadedTextSelector,
        )
      } finally {
        window.close()
      }
    }
    expect(resolve('the selected words here')).toEqual({
      textStart: 4,
      textEnd: 18,
    })
    expect(
      resolve('the selected words here the selected words here'),
    ).toBeNull()
  })

  test('quote creation is hintless and preserves context boundary spaces without R2 reads', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const result = await buildQuoteAnchor(access, {
      quote: ' missing   words ',
      before: 'before  ',
      after: '  after',
    })
    expect(result).toEqual({
      kind: 'ok',
      anchor: {
        selectorFormat: 'quote-v1',
        quotedText: 'missing words',
        prefixText: 'before ',
        suffixText: ' after',
        textStart: null,
        textEnd: null,
        cssPath: null,
      },
    })
    expect(sqliteRef.bucketGetCount).toBe(0)
  })

  test.each([
    { textStart: -1 },
    { textEnd: 999 },
    { textStart: Number.NaN },
    { textHash: 'bad' },
    { ambiguousAtCreation: undefined },
    { versionId: undefined },
    { prefixText: 'x'.repeat(401) },
    { quotedText: 42 },
    { selectorFormat: 'unknown' },
  ])('rejects malformed modern selectors without writes: %j', async (patch) => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const result = await createCommentThread(
      fixture.db,
      access,
      viewerUser,
      'Check',
      { ...selector, ...patch } as typeof selector,
    )
    expect(result.kind).toBe('invalid-anchor')
    expect(
      await fixture.db.selectFrom('comment_threads').selectAll().execute(),
    ).toEqual([])
  })

  test('rejects both an already stale selection and a version change at commit atomically', async () => {
    const oldAccess = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const newAccess = await addVersion('v2', 1)
    expect(
      (
        await createCommentThread(
          fixture.db,
          newAccess,
          viewerUser,
          'Check',
          selector,
        )
      ).kind,
    ).toBe('version-conflict')
    expect(
      (
        await createCommentThread(
          fixture.db,
          oldAccess,
          viewerUser,
          'Check',
          selector,
        )
      ).kind,
    ).toBe('version-conflict')
    expect(
      await fixture.db.selectFrom('comment_threads').selectAll().execute(),
    ).toEqual([])
    expect(
      await fixture.db.selectFrom('comment_messages').selectAll().execute(),
    ).toEqual([])
    expect(
      await fixture.db.selectFrom('comment_anchors').selectAll().execute(),
    ).toEqual([])
  })

  test('original context survives current-version checks and deletion of the original version', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const created = await createCommentThread(
      fixture.db,
      access,
      viewerUser,
      'Check',
      {
        ...selector,
        locus: {
          headings: ['Teams', 'Training'],
          block_text: 'selected words',
        },
      },
    )
    if (created.kind !== 'ok') throw new Error('creation failed')
    const current = await addVersion('v2', 1)
    const read = async () =>
      toAgentCommentThread(
        (await loadCommentThreads(fixture.db, current, viewerUser))[0]!,
      ).anchor
    const metadata = {
      locus: { headings: ['Teams', 'Training'], block_text: 'selected words' },
      quote_before: 'the ',
      quote_after: ' here',
      version_id: 'v1',
      ambiguous_at_creation: false,
    }
    expect(await read()).toMatchObject({
      ...metadata,
      state: 'orphaned',
      position_state: 'unchecked',
    })
    await storeAnchorResolutions(fixture.db, current, {
      versionId: 'v2',
      generation: 1,
      frameToken,
      targetPath: '/artifact.html',
      results: [
        {
          threadId: created.threadId,
          state: 'needs-check',
          textStart: null,
          textEnd: null,
          textHash: null,
        },
      ],
    })
    expect(await read()).toMatchObject({
      ...metadata,
      state: 'orphaned',
      position_state: 'needs-check',
    })
    await fixture.db.deleteFrom('versions').where('id', '=', 'v1').execute()
    expect(await read()).toMatchObject({
      ...metadata,
      version_id: null,
      position_state: 'needs-check',
    })
  })

  test('persists per-version results and reuses the last valid hint without changing the selector', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const created = await createCommentThread(
      fixture.db,
      access,
      viewerUser,
      'Check',
      selector,
    )
    if (created.kind !== 'ok') throw new Error('creation failed')
    const attached = (start: number) => ({
      threadId: created.threadId,
      state: 'attached' as const,
      textStart: start,
      textEnd: start + 14,
      textHash: 'c'.repeat(64),
    })
    const write = (
      versionId: string,
      generation: number,
      result:
        | ReturnType<typeof attached>
        | {
            threadId: string
            state: 'needs-check'
            textStart: null
            textEnd: null
            textHash: null
          },
    ) =>
      storeAnchorResolutions(fixture.db, access, {
        versionId,
        generation,
        frameToken,
        targetPath: '/artifact.html',
        results: [result],
      })
    expect(await write('v1', 1, attached(24))).toBe(true)
    expect(
      (await loadCommentThreads(fixture.db, access, viewerUser))[0]!.subject,
    ).toMatchObject({ state: 'attached', positionState: 'attached' })
    const v2 = await addVersion('v2', 1)
    expect(
      (await loadCommentThreads(fixture.db, v2, viewerUser))[0]!.subject,
    ).toMatchObject({ positionState: 'unchecked', textStart: 24 })
    expect(await write('v2', 2, attached(100))).toBe(true)
    expect(await write('v2', 1, attached(999))).toBe(true)
    expect(await write('v2', 2, attached(888))).toBe(true)
    expect(
      (await loadCommentThreads(fixture.db, v2, viewerUser))[0]!.subject,
    ).toMatchObject({ positionState: 'attached', textStart: 100 })
    // A later write on an older version must not replace this version's hints.
    expect(
      await write('v1', 4, { ...attached(24), textHash: 'd'.repeat(64) }),
    ).toBe(true)
    await fixture.db
      .updateTable('comment_anchor_results')
      .set({ updated_at: '2099-01-01' })
      .where('version_id', '=', 'v1')
      .execute()
    expect(
      (await loadCommentThreads(fixture.db, v2, viewerUser))[0]!.subject,
    ).toMatchObject({ textStart: 100, textHash: 'c'.repeat(64) })
    await fixture.db
      .updateTable('comment_anchor_results')
      .set({ updated_at: '2000-01-01' })
      .where('version_id', '=', 'v1')
      .execute()
    expect(
      await write('v2', 3, {
        threadId: created.threadId,
        state: 'needs-check',
        textStart: null,
        textEnd: null,
        textHash: null,
      }),
    ).toBe(true)
    const v3 = await addVersion('v3', 2)
    expect(
      (await loadCommentThreads(fixture.db, v3, viewerUser))[0]!.subject,
    ).toMatchObject({
      positionState: 'unchecked',
      textStart: 100,
      textHash: 'c'.repeat(64),
    })
    expect(
      (await loadCommentThreads(fixture.db, access, viewerUser))[0]!.subject,
    ).toMatchObject({ positionState: 'attached', textStart: 24 })
    const row = await fixture.db
      .selectFrom('comment_anchors')
      .selectAll()
      .executeTakeFirstOrThrow()
    expect(row).toMatchObject({
      quoted_text: selector.quotedText,
      prefix_text: selector.prefixText,
      suffix_text: selector.suffixText,
      text_start: 24,
      text_hash: selector.textHash,
    })
    await fixture.db
      .deleteFrom('comment_threads')
      .where('id', '=', created.threadId)
      .execute()
    expect(
      await fixture.db
        .selectFrom('comment_anchor_results')
        .selectAll()
        .execute(),
    ).toEqual([])
    expect(sqliteRef.bucketGetCount).toBe(0)
  })

  test('rejects cross-artifact and wrong-path resolution batches before any write', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const created = await createCommentThread(
      fixture.db,
      access,
      viewerUser,
      'Check',
      selector,
    )
    if (created.kind !== 'ok') throw new Error('creation failed')
    const input = {
      versionId: 'v1',
      targetPath: '/artifact.html',
      frameToken,
      generation: 1,
      results: [
        {
          threadId: created.threadId,
          state: 'attached' as const,
          textStart: 24,
          textEnd: 38,
          textHash: selector.textHash,
        },
      ],
    }
    const shareable = await fixture.db
      .selectFrom('shareables')
      .selectAll()
      .where('id', '=', 's1')
      .executeTakeFirstOrThrow()
    await fixture.db
      .insertInto('shareables')
      .values({ ...shareable, id: 's2', current_version_id: null })
      .execute()
    const thread = await fixture.db
      .selectFrom('comment_threads')
      .selectAll()
      .where('id', '=', created.threadId)
      .executeTakeFirstOrThrow()
    await fixture.db
      .insertInto('comment_threads')
      .values({ ...thread, id: 'other-thread', shareable_id: 's2' })
      .execute()
    const anchor = await fixture.db
      .selectFrom('comment_anchors')
      .selectAll()
      .where('thread_id', '=', created.threadId)
      .executeTakeFirstOrThrow()
    await fixture.db
      .insertInto('comment_anchors')
      .values({ ...anchor, id: 'other-anchor', thread_id: 'other-thread' })
      .execute()
    for (const patch of [
      {
        results: [
          ...input.results,
          { ...input.results[0]!, threadId: 'other-thread' },
        ],
      },
      { versionId: 'other-version' },
      { targetPath: '/other.html' },
    ]) {
      expect(
        await storeAnchorResolutions(fixture.db, access, {
          ...input,
          ...patch,
        }),
      ).toBe(false)
    }
    expect(
      await fixture.db
        .selectFrom('comment_anchor_results')
        .selectAll()
        .execute(),
    ).toEqual([])
  })

  async function useStaticSite(fallbackToIndex: boolean) {
    await fixture.db
      .insertInto('versions')
      .values({
        id: 'sv1',
        shareable_id: 's1',
        artifact_kind: 'static_site',
        status: 'published',
        entrypoint_path: '/index.html',
        r2_key: 'ws1/s1/sv1/',
        size_bytes: 300,
        sha256: 'site',
        fallback_to_index: fallbackToIndex ? 1 : 0,
        created_by_id: ownerUser.id,
        created_at: '2026-05-29T00:01:00.000Z',
        published_at: '2026-05-29T00:01:00.000Z',
      })
      .execute()
    await fixture.db
      .insertInto('version_files')
      .values(
        ['/index.html', '/docs/page.html', '/café.html'].map((path) => ({
          id: `file:${path}`,
          version_id: 'sv1',
          path,
          r2_key: `ws1/s1/sv1${path}`,
          mime_type: 'text/html',
          size_bytes: 100,
          sha256: path,
          created_at: '2026-05-29T00:01:00.000Z',
        })),
      )
      .execute()
    await fixture.db
      .updateTable('shareables')
      .set({ current_version_id: 'sv1', artifact_kind: 'static_site' })
      .where('id', '=', 's1')
      .execute()
    return (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
  }
  const siteSelector = { ...selector, versionId: 'sv1' }

  test('static-site text threads keep their own file or route location', async () => {
    const access = await useStaticSite(true)
    const created = []
    for (const targetPath of [
      '/docs/page.html',
      '/café.html',
      '/settings',
      '/index.html#/billing',
      '/index.html#!/caf%C3%A9',
      // With fallback to index the root route stays `/`.
      '/',
      '/#/billing',
    ]) {
      const result = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Here',
        { ...siteSelector, targetPath },
      )
      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') throw new Error('creation failed')
      created.push([result.threadId, targetPath])
    }
    // Whole-artifact comments remain available.
    expect(
      (await createCommentThread(fixture.db, access, viewerUser, 'Whole')).kind,
    ).toBe('ok')
    const threads = await loadCommentThreads(fixture.db, access, viewerUser)
    for (const [threadId, targetPath] of created)
      expect(
        threads.find((thread) => thread.id === threadId)?.subject,
      ).toMatchObject({ kind: 'text', targetPath, positionState: 'unchecked' })
    // Agents still cannot post quoted text on a static site.
    expect(buildQuoteAnchor(access, { quote: 'selected words' })).toEqual({
      kind: 'unsupported',
    })
  })

  test('static-site creation rejects locations outside the version without writing', async () => {
    const access = await useStaticSite(false)
    for (const targetPath of [
      undefined,
      '/missing.html',
      '/settings',
      '/docs/../index.html',
      '//evil.example/index.html',
      'https://evil.example/index.html',
      '/artifact.html',
      '/docs/page.html#intro',
      '/index.html#/caf%E9',
      '/index.html#/café',
      '/café.html',
      // Without fallback the root is stored as /index.html.
      '/',
      '/#/billing',
      // Unpaired surrogates cannot be encoded into a URL.
      '/index.html#/\ud800',
      '/\ud800.html',
    ]) {
      expect(
        await createCommentThread(fixture.db, access, viewerUser, 'Here', {
          ...siteSelector,
          targetPath,
        }),
      ).toEqual({ kind: 'invalid-anchor' })
    }
    expect(
      await createCommentThread(fixture.db, access, viewerUser, 'Here', {
        ...siteSelector,
        selectorFormat: 'quote-v1',
        textStart: null,
        textEnd: null,
        textHash: undefined,
        ambiguousAtCreation: undefined,
        versionId: undefined,
        targetPath: '/index.html',
      }),
    ).toEqual({ kind: 'invalid-anchor' })
    expect(
      await fixture.db.selectFrom('comment_threads').selectAll().execute(),
    ).toEqual([])
  })

  test('static-site threads can be posted on a directory served by its index.html', async () => {
    const access = await useStaticSite(false)
    await fixture.db
      .insertInto('version_files')
      .values({
        id: 'file:/guide/index.html',
        version_id: 'sv1',
        path: '/guide/index.html',
        r2_key: 'ws1/s1/sv1/guide/index.html',
        mime_type: 'text/html',
        size_bytes: 100,
        sha256: '/guide/index.html',
        created_at: '2026-05-29T00:01:00.000Z',
      })
      .execute()
    const result = await createCommentThread(
      fixture.db,
      access,
      viewerUser,
      'Here',
      { ...siteSelector, targetPath: '/guide' },
    )
    expect(result.kind).toBe('ok')
  })

  test('static-site position writes are scoped to the thread location', async () => {
    const access = await useStaticSite(true)
    const ids: Record<string, string> = {}
    for (const targetPath of ['/docs/page.html', '/settings']) {
      const result = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Here',
        { ...siteSelector, targetPath },
      )
      if (result.kind !== 'ok') throw new Error('creation failed')
      ids[targetPath] = result.threadId
    }
    const events = async () =>
      (await fixture.db.selectFrom('activities').selectAll().execute()).length
    const eventCount = await events()
    const write = (targetPath: string, threadIds: string[]) =>
      storeAnchorResolutions(fixture.db, access, {
        versionId: 'sv1',
        targetPath,
        frameToken,
        generation: 1,
        results: threadIds.map((threadId) => ({
          threadId,
          state: 'attached',
          textStart: 24,
          textEnd: 38,
          textHash: selector.textHash,
        })),
      })
    // One route cannot save results for another route's thread, nor can a
    // path outside the version or another version.
    expect(
      await write('/docs/page.html', [
        ids['/docs/page.html']!,
        ids['/settings']!,
      ]),
    ).toBe(false)
    expect(await write('/settings', [ids['/docs/page.html']!])).toBe(false)
    expect(await write('/missing.html', [])).toBe(false)
    expect(await write('/docs/page.html#intro', [])).toBe(false)
    expect(await write('/settings#/\ud800', [ids['/settings']!])).toBe(false)
    expect(
      await storeAnchorResolutions(fixture.db, access, {
        versionId: 'v1',
        targetPath: '/docs/page.html',
        frameToken,
        generation: 1,
        results: [],
      }),
    ).toBe(false)
    expect(
      await fixture.db
        .selectFrom('comment_anchor_results')
        .selectAll()
        .execute(),
    ).toEqual([])
    expect(await write('/docs/page.html', [ids['/docs/page.html']!])).toBe(true)
    const threads = await loadCommentThreads(fixture.db, access, viewerUser)
    expect(
      threads.find((thread) => thread.id === ids['/docs/page.html'])?.subject,
    ).toMatchObject({ state: 'attached', positionState: 'attached' })
    expect(
      threads.find((thread) => thread.id === ids['/settings'])?.subject,
    ).toMatchObject({ positionState: 'unchecked' })
    // Position-only writes create no activity or unread events.
    expect(await events()).toBe(eventCount)
  })

  test('persists trimmed legacy quotes and valid peers while skipping a mismatched result', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const quote = ' selected   words \n'
    const ids: string[] = []
    for (const selectorFormat of [
      undefined,
      'quote-v1',
      'normalized-v1',
    ] as const) {
      const anchor =
        selectorFormat === 'normalized-v1'
          ? selector
          : {
              quotedText: quote,
              prefixText: 'before',
              suffixText: 'after',
              selectorFormat: 'quote-v1' as const,
              textStart: null,
              textEnd: null,
              cssPath: null,
            }
      const created = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Check',
        anchor,
      )
      if (created.kind !== 'ok') throw new Error('creation failed')
      if (!selectorFormat)
        await fixture.db
          .updateTable('comment_anchors')
          .set({ selector_format: null })
          .where('thread_id', '=', created.threadId)
          .execute()
      ids.push(created.threadId)
    }
    const invalid = await createCommentThread(
      fixture.db,
      access,
      viewerUser,
      'Invalid position',
      selector,
    )
    if (invalid.kind !== 'ok') throw new Error('creation failed')
    const result = (threadId: string, textEnd = 21) => ({
      threadId,
      state: 'attached' as const,
      textStart: 7,
      textEnd,
      textHash: 'c'.repeat(64),
    })
    expect(
      await storeAnchorResolutions(fixture.db, access, {
        versionId: 'v1',
        targetPath: '/artifact.html',
        frameToken,
        generation: 1,
        results: [
          result(ids[0]!),
          result(invalid.threadId, 99),
          result(ids[1]!),
          result(ids[2]!),
        ],
      }),
    ).toBe(true)
    const rows = await fixture.db
      .selectFrom('comment_anchor_results')
      .innerJoin(
        'comment_anchors',
        'comment_anchors.id',
        'comment_anchor_results.anchor_id',
      )
      .select([
        'comment_anchors.thread_id',
        'comment_anchors.quoted_text',
        'comment_anchor_results.hint_start',
        'comment_anchor_results.hint_end',
        'comment_anchor_results.state',
      ])
      .execute()
    expect(rows.map((row) => row.thread_id).sort()).toEqual([...ids].sort())
    for (const row of rows) {
      expect(row).toMatchObject({
        state: 'attached',
        hint_start: 7,
        hint_end: 21,
      })
      expect(row.quoted_text).toBe(
        row.thread_id === ids[2] ? selector.quotedText : quote,
      )
    }
  })

  test('skips deleted threads and preserves attachment against late missing results from other frames', async () => {
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    const created = await createCommentThread(
      fixture.db,
      access,
      viewerUser,
      'Check',
      selector,
    )
    if (created.kind !== 'ok') throw new Error('creation failed')
    const write = (token: string, generation: number, attached: boolean) =>
      storeAnchorResolutions(fixture.db, access, {
        versionId: 'v1',
        targetPath: '/artifact.html',
        frameToken: token,
        generation,
        results: [
          {
            threadId: 'deleted-thread',
            state: 'needs-check',
            textStart: null,
            textEnd: null,
            textHash: null,
          },
          {
            threadId: created.threadId,
            state: attached ? 'attached' : 'needs-check',
            textStart: attached ? 24 : null,
            textEnd: attached ? 38 : null,
            textHash: attached ? selector.textHash : null,
          },
        ],
      })
    const state = async () =>
      (
        await fixture.db
          .selectFrom('comment_anchor_results')
          .selectAll()
          .executeTakeFirstOrThrow()
      ).state
    expect(await write('a'.repeat(64), 1, false)).toBe(true)
    expect(await state()).toBe('needs-check')
    expect(await write('b'.repeat(64), 1, true)).toBe(true)
    expect(await state()).toBe('attached')
    expect(await write('c'.repeat(64), 1, false)).toBe(true)
    expect(await state()).toBe('attached')
    const retained = await fixture.db
      .selectFrom('comment_anchor_results')
      .selectAll()
      .executeTakeFirstOrThrow()
    expect(retained).toMatchObject({
      state: 'attached',
      frame_token: 'b'.repeat(64),
      generation: 1,
      hint_start: 24,
      hint_end: 38,
      text_hash: selector.textHash,
    })
    expect(await write('b'.repeat(64), 2, false)).toBe(true)
    expect(await state()).toBe('needs-check')
    expect(await write('b'.repeat(64), 1, true)).toBe(true)
    expect(await state()).toBe('needs-check')
    expect(await write('c'.repeat(64), 1, true)).toBe(true)
    expect(await state()).toBe('attached')
  })

  test('allows owner and thread creator to resolve, but rejects another viewer', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'Please check this.',
    )
    const threadId = created.kind === 'ok' ? created.threads[0]!.id : ''

    const otherAccess = await loadCommentAccess(
      fixture.db,
      otherViewerUser,
      's1',
    )
    const rejected = await changeComment(
      fixture.db,
      otherAccess!,
      otherViewerUser,
      { kind: 'update', threadId: threadId, resolved: true },
    )
    expect(rejected.kind).toBe('forbidden')

    const resolvedByOwner = await changeComment(
      fixture.db,
      access!,
      ownerUser,
      { kind: 'update', threadId: threadId, resolved: true },
    )
    expect(resolvedByOwner.kind).toBe('ok')
    expect(
      resolvedByOwner.kind === 'ok' ? resolvedByOwner.threads[0]?.status : '',
    ).toBe('resolved')

    const reopenedByCreator = await changeComment(
      fixture.db,
      access!,
      viewerUser,
      { kind: 'update', threadId: threadId, resolved: false },
    )
    expect(reopenedByCreator.kind).toBe('ok')
    expect(
      reopenedByCreator.kind === 'ok'
        ? reopenedByCreator.threads[0]?.status
        : '',
    ).toBe('open')
  })

  test.each([true, false])(
    'status %s repeats preserve storage and notifications after authorization',
    async (resolved) => {
      const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
      const created = await createCommentThread(
        fixture.db,
        access!,
        viewerUser,
        'Please check this.',
      )
      if (created.kind !== 'ok') throw new Error('seed failed')
      const threadId = created.threadId
      if (!resolved) {
        await changeComment(fixture.db, access!, viewerUser, {
          kind: 'update',
          threadId: threadId,
          resolved: true,
        })
      }
      sqliteRef.liveNotifications = []
      vi.setSystemTime(new Date('2026-05-29T01:00:00.000Z'))
      const transitioned = await changeComment(fixture.db, access!, ownerUser, {
        kind: 'update',
        threadId: threadId,
        resolved: resolved,
      })
      expect(transitioned.kind).toBe('ok')
      expect(sqliteRef.liveNotifications).toHaveLength(1)
      const before = await fixture.db
        .selectFrom('comment_threads')
        .selectAll()
        .execute()
      const messages = await fixture.db
        .selectFrom('comment_messages')
        .selectAll()
        .execute()
      expect(before[0]).toMatchObject({
        status: resolved ? 'resolved' : 'open',
        resolved_by_id: resolved ? ownerUser.id : null,
        resolved_at: resolved ? '2026-05-29T01:00:00.000Z' : null,
        updated_at: '2026-05-29T01:00:00.000Z',
      })
      sqliteRef.liveNotifications = []
      const update = vi.spyOn(fixture.db, 'updateTable')
      const insert = vi.spyOn(fixture.db, 'insertInto')
      const remove = vi.spyOn(fixture.db, 'deleteFrom')
      vi.setSystemTime(new Date('2026-05-29T02:00:00.000Z'))
      const repeated = await changeComment(fixture.db, access!, viewerUser, {
        kind: 'update',
        threadId: threadId,
        resolved: resolved,
      })
      expect(repeated.kind).toBe('ok')
      expect(repeated.kind === 'ok' ? repeated.threads[0] : null).toMatchObject(
        {
          id: threadId,
          status: resolved ? 'resolved' : 'open',
          updatedAt: before[0]!.updated_at,
          resolvedAt: before[0]!.resolved_at,
        },
      )
      expect(
        await fixture.db.selectFrom('comment_threads').selectAll().execute(),
      ).toEqual(before)
      expect(
        await fixture.db.selectFrom('comment_messages').selectAll().execute(),
      ).toEqual(messages)
      expect(update).not.toHaveBeenCalled()
      expect(insert).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
      expect(sqliteRef.liveNotifications).toEqual([])
      const otherAccess = await loadCommentAccess(
        fixture.db,
        otherViewerUser,
        's1',
      )
      expect(
        await changeComment(fixture.db, otherAccess!, otherViewerUser, {
          kind: 'update',
          threadId: threadId,
          resolved: resolved,
        }),
      ).toEqual({ kind: 'forbidden' })
      expect(
        await changeComment(fixture.db, access!, viewerUser, {
          kind: 'update',
          threadId: 'missing-thread',
          resolved: resolved,
        }),
      ).toEqual({ kind: 'invalid-thread' })
      vi.restoreAllMocks()
    },
  )

  test.each([true, false])(
    'changeComment status %s no-op preserves the bounded viewer window',
    async (resolved) => {
      const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
      for (let i = 0; i <= COMMENT_THREAD_LIST_LIMIT; i++) {
        await seedHistory(1, `window-${String(i).padStart(3, '0')}`)
      }
      if (resolved) {
        await fixture.db
          .updateTable('comment_threads')
          .set({
            status: 'resolved',
            resolved_by_id: viewerUser.id,
            resolved_at: '2026-05-28T00:00:00.000Z',
          })
          .execute()
      }
      const before = await fixture.db
        .selectFrom('comment_threads')
        .selectAll()
        .orderBy('id')
        .execute()
      const messages = await fixture.db
        .selectFrom('comment_messages')
        .selectAll()
        .orderBy('id')
        .execute()
      const window = await loadCommentThreads(fixture.db, access!, viewerUser)
      expect(window).toHaveLength(COMMENT_THREAD_LIST_LIMIT)
      const threadId = before.at(-1)!.id
      expect(window.map((thread) => thread.id)).not.toContain(threadId)
      sqliteRef.liveNotifications = []
      const update = vi.spyOn(fixture.db, 'updateTable')
      const insert = vi.spyOn(fixture.db, 'insertInto')
      const remove = vi.spyOn(fixture.db, 'deleteFrom')
      vi.setSystemTime(new Date('2026-05-29T02:00:00.000Z'))
      const result = await changeComment(fixture.db, access!, viewerUser, {
        kind: 'update',
        threadId,
        resolved,
      })
      expect(result.kind).toBe('ok')
      expect(await loadCommentThreads(fixture.db, access!, viewerUser)).toEqual(
        window,
      )
      expect(
        await fixture.db
          .selectFrom('comment_threads')
          .selectAll()
          .orderBy('id')
          .execute(),
      ).toEqual(before)
      expect(
        await fixture.db
          .selectFrom('comment_messages')
          .selectAll()
          .orderBy('id')
          .execute(),
      ).toEqual(messages)
      expect(update).not.toHaveBeenCalled()
      expect(insert).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
      expect(sqliteRef.liveNotifications).toEqual([])
      vi.restoreAllMocks()
    },
  )

  test('allows workspace admin to resolve', async () => {
    await fixture.db
      .updateTable('workspaces')
      .set({ plan: 'team' })
      .where('id', '=', 'ws1')
      .execute()
    await fixture.db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws1',
        user_id: adminUser.id,
        role: 'admin',
        status: 'active',
        created_at: '2026-05-29T00:00:00.000Z',
        updated_at: '2026-05-29T00:00:00.000Z',
      })
      .execute()
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'Please check this.',
    )
    const threadId = created.kind === 'ok' ? created.threads[0]!.id : ''
    const adminAccess = await loadCommentAccess(fixture.db, adminUser, 's1')

    const resolved = await changeComment(fixture.db, adminAccess!, adminUser, {
      kind: 'update',
      threadId: threadId,
      resolved: true,
    })

    expect(resolved.kind).toBe('ok')
    expect(resolved.kind === 'ok' ? resolved.threads[0]?.status : '').toBe(
      'resolved',
    )
  })

  test('lets authors edit messages and permitted users physically delete messages', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First comment',
    )
    const threadId = created.kind === 'ok' ? created.threads[0]!.id : ''
    vi.setSystemTime(new Date('2026-05-29T00:05:00.000Z'))
    await replyToCommentThread(
      fixture.db,
      access!,
      ownerUser,
      threadId,
      'Reply',
    )
    const before = await loadCommentThreads(fixture.db, access!, viewerUser)
    const firstMessage = before[0]!.messages[0]!
    const replyMessage = before[0]!.messages[1]!

    vi.setSystemTime(new Date('2026-05-29T00:10:00.000Z'))
    const unchanged = await changeComment(fixture.db, access!, viewerUser, {
      kind: 'update',
      messageId: firstMessage.id,
      body: 'First comment',
    })
    expect(unchanged.kind).toBe('ok')
    expect(
      unchanged.kind === 'ok'
        ? unchanged.threads[0]?.messages[0]?.updatedAt
        : '',
    ).toBe(firstMessage.updatedAt)

    const edited = await changeComment(fixture.db, access!, viewerUser, {
      kind: 'update',
      messageId: firstMessage.id,
      body: 'Edited comment',
    })
    expect(edited.kind).toBe('ok')
    expect(
      edited.kind === 'ok' ? edited.threads[0]?.messages[0]?.body : '',
    ).toBe('Edited comment')
    await expect(
      changeComment(fixture.db, access!, otherViewerUser, {
        kind: 'update',
        messageId: firstMessage.id,
        body: 'Not mine',
      }),
    ).resolves.toEqual({ kind: 'forbidden' })

    const deleted = await changeComment(fixture.db, access!, ownerUser, {
      kind: 'delete',
      messageId: replyMessage.id,
    })
    expect(deleted.kind).toBe('ok')
    expect(
      deleted.kind === 'ok' ? deleted.threads[0]?.messages : [],
    ).toHaveLength(1)
  })

  test('changeComment returns target thread state for edits and status changes', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First comment',
    )
    const threadId = created.kind === 'ok' ? created.threadId : ''
    const messageId =
      created.kind === 'ok' ? created.threads[0]!.messages[0]!.id : ''

    const edited = await changeComment(fixture.db, access!, viewerUser, {
      kind: 'update',
      messageId,
      body: 'Edited comment',
    })

    expect(edited.kind).toBe('ok')
    expect(edited.kind === 'ok' ? edited.threadId : '').toBe(threadId)
    expect(
      edited.kind === 'ok' && !('deleted' in edited)
        ? edited.thread!.messages[0]?.body
        : '',
    ).toBe('Edited comment')

    const resolved = await changeComment(fixture.db, access!, viewerUser, {
      kind: 'update',
      threadId,
      resolved: true,
    })

    expect(resolved.kind).toBe('ok')
    expect(
      resolved.kind === 'ok' && !('deleted' in resolved)
        ? resolved.thread!.status
        : '',
    ).toBe('resolved')
  })

  test('changeComment reports whether deleting a message removed the thread', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First comment',
    )
    const threadId = created.kind === 'ok' ? created.threadId : ''
    vi.setSystemTime(new Date('2026-05-29T00:05:00.000Z'))
    await replyToCommentThread(
      fixture.db,
      access!,
      ownerUser,
      threadId,
      'Reply',
    )
    const before = await loadCommentThreads(fixture.db, access!, viewerUser)
    const firstMessageId = before[0]!.messages[0]!.id
    const replyMessageId = before[0]!.messages[1]!.id

    const deletedReply = await changeComment(fixture.db, access!, ownerUser, {
      kind: 'delete',
      messageId: replyMessageId,
    })

    expect(deletedReply.kind).toBe('ok')
    expect(
      deletedReply.kind === 'ok' && 'deleted' in deletedReply
        ? deletedReply.threadDeleted
        : true,
    ).toBe(false)
    expect(
      deletedReply.kind === 'ok' && 'deleted' in deletedReply
        ? deletedReply.thread?.messages.map((message) => message.id)
        : [],
    ).toEqual([firstMessageId])

    const deletedLastMessage = await changeComment(
      fixture.db,
      access!,
      viewerUser,
      { kind: 'delete', threadId, messageId: firstMessageId },
    )

    expect(deletedLastMessage.kind).toBe('ok')
    expect(
      deletedLastMessage.kind === 'ok' && 'deleted' in deletedLastMessage
        ? deletedLastMessage.threadDeleted
        : false,
    ).toBe(true)
  })

  test('deleting the last message removes the thread and anchor', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First comment',
      {
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
        prefixText: 'the',
        suffixText: 'here',
        textStart: null,
        textEnd: null,
        cssPath: null,
      },
    )
    const messageId =
      created.kind === 'ok' ? created.threads[0]!.messages[0]!.id : ''
    fixture.sqlite.exec('PRAGMA foreign_keys = OFF')

    const deleted = await changeComment(fixture.db, access!, viewerUser, {
      kind: 'delete',
      messageId: messageId,
    })

    expect(deleted).toMatchObject({ kind: 'ok', threads: [] })
    const anchorCount = await fixture.db
      .selectFrom('comment_anchors')
      .select((eb) => eb.fn.count<number>('id').as('count'))
      .executeTakeFirstOrThrow()
    expect(Number(anchorCount.count)).toBe(0)
  })

  test('lets permitted users delete a whole thread with replies', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First comment',
      {
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
        prefixText: 'the',
        suffixText: 'here',
        textStart: null,
        textEnd: null,
        cssPath: null,
      },
    )
    const threadId = created.kind === 'ok' ? created.threads[0]!.id : ''
    await replyToCommentThread(
      fixture.db,
      access!,
      ownerUser,
      threadId,
      'Reply',
    )

    await expect(
      deleteCommentThread(fixture.db, access!, otherViewerUser, threadId),
    ).resolves.toEqual({ kind: 'forbidden' })

    const deleted = await deleteCommentThread(
      fixture.db,
      access!,
      viewerUser,
      threadId,
    )

    expect(deleted).toMatchObject({ kind: 'ok', threads: [] })
    const messageCount = await fixture.db
      .selectFrom('comment_messages')
      .select((eb) => eb.fn.count<number>('id').as('count'))
      .executeTakeFirstOrThrow()
    const anchorCount = await fixture.db
      .selectFrom('comment_anchors')
      .select((eb) => eb.fn.count<number>('id').as('count'))
      .executeTakeFirstOrThrow()
    expect(Number(messageCount.count)).toBe(0)
    expect(Number(anchorCount.count)).toBe(0)
  })

  test('rejects invalid bodies and replies to resolved threads', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    await expect(
      createCommentThread(fixture.db, access!, viewerUser, '   '),
    ).resolves.toEqual({ kind: 'invalid-body' })
    await expect(
      createCommentThread(fixture.db, access!, viewerUser, 'x'.repeat(4001)),
    ).resolves.toEqual({ kind: 'invalid-body' })

    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'Please check this.',
    )
    const threadId = created.kind === 'ok' ? created.threads[0]!.id : ''
    await changeComment(fixture.db, access!, viewerUser, {
      kind: 'update',
      threadId: threadId,
      resolved: true,
    })

    await expect(
      replyToCommentThread(fixture.db, access!, ownerUser, threadId, 'Reply'),
    ).resolves.toEqual({ kind: 'closed-thread' })
  })

  test('uses batch for thread creation so partial failures leave no empty thread', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    sqliteRef.failNextBatch = true

    const result = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First comment',
    )

    expect(result.kind).toBe('commit-failed')
    const threadCount = await fixture.db
      .selectFrom('comment_threads')
      .select((eb) => eb.fn.count<number>('id').as('count'))
      .executeTakeFirstOrThrow()
    expect(Number(threadCount.count)).toBe(0)
  })

  test('deleting the shareable cascades comment threads, messages, and anchors', async () => {
    const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
    const created = await createCommentThread(
      fixture.db,
      access!,
      viewerUser,
      'First comment',
      {
        selectorFormat: 'quote-v1',
        quotedText: 'First',
        prefixText: '',
        suffixText: 'comment',
        textStart: null,
        textEnd: null,
        cssPath: null,
      },
    )
    expect(created.kind).toBe('ok')

    await fixture.db.deleteFrom('shareables').where('id', '=', 's1').execute()

    const [threads, messages, anchors] = await Promise.all([
      fixture.db
        .selectFrom('comment_threads')
        .select((eb) => eb.fn.count<number>('id').as('count'))
        .executeTakeFirstOrThrow(),
      fixture.db
        .selectFrom('comment_messages')
        .select((eb) => eb.fn.count<number>('id').as('count'))
        .executeTakeFirstOrThrow(),
      fixture.db
        .selectFrom('comment_anchors')
        .select((eb) => eb.fn.count<number>('id').as('count'))
        .executeTakeFirstOrThrow(),
    ])
    expect(Number(threads.count)).toBe(0)
    expect(Number(messages.count)).toBe(0)
    expect(Number(anchors.count)).toBe(0)
  })

  async function seedHistory(count: number, id = 'history') {
    const at = '2026-05-28T00:00:00.000Z'
    await fixture.db
      .insertInto('comment_threads')
      .values({
        id,
        shareable_id: 's1',
        status: 'open',
        created_by_id: viewerUser.id,
        resolved_by_id: null,
        resolved_at: null,
        created_at: at,
        updated_at: at,
      })
      .execute()
    const insert = fixture.sqlite.prepare(
      'INSERT INTO comment_messages (id, thread_id, body, created_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    for (let i = 0; i < count; i++)
      insert.run(
        `${id}-${String(i).padStart(4, '0')}`,
        id,
        `Message ${i}`,
        viewerUser.id,
        at,
        at,
      )
    return (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
  }

  test.each([0, 1, 3, 4, 200])(
    'bounds initial windows with %i replies before loading bodies',
    async (replies) => {
      const access = await seedHistory(replies + 1)
      const prepare = vi.spyOn(fixture.sqlite, 'prepare')
      const [thread] = await loadCommentThreads(fixture.db, access, viewerUser)
      expect(thread!.messageCount).toBe(replies + 1)
      expect(thread!.replyCount).toBe(replies)
      expect(thread!.messages.map((message) => message.body)).toEqual([
        'Message 0',
        ...Array.from(
          { length: Math.min(3, replies) },
          (_, i) => `Message ${Math.max(1, replies - 2) + i}`,
        ),
      ])
      expect(Boolean(thread!.olderCursor)).toBe(replies > 3)
      const bodies = prepare.mock.calls
        .map(([query]) => query)
        .filter((query) => query.includes('"comment_messages"."body"'))
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toContain('"comment_messages"."id" in (')
      expect(
        prepare.mock.calls.some(([query]) => query.includes('count(')),
      ).toBe(false)
      prepare.mockRestore()
    },
  )

  test.each(['initial', 'before', 'through', 'around'] as const)(
    '%s message window selects bounded bodies in one statement after any target lookup',
    async (mode) => {
      await seedHistory(200)
      const boundary = messageCursor('history', {
        id: 'history-0100',
        createdAt: '2026-05-28T00:00:00.000Z',
      })
      const request =
        mode === 'initial'
          ? {}
          : mode === 'around'
            ? { aroundMessageId: 'history-0100', limit: 50 }
            : { [mode]: boundary, limit: 50 }
      const prepare = vi.spyOn(fixture.sqlite, 'prepare')
      const result = await loadMessageWindow(
        fixture.db,
        'history',
        viewerUser.id,
        false,
        request,
      )
      expect(result.kind).toBe('ok')
      const queries = prepare.mock.calls.map(([query]) => query)
      expect(queries).toHaveLength(mode === 'around' ? 2 : 1)
      expect(
        queries.filter((query) => query.includes('"comment_messages"."body"')),
      ).toHaveLength(1)
      expect(result.kind === 'ok' && result.messages).toHaveLength(
        mode === 'initial' ? 4 : 51,
      )
      expect(result.kind === 'ok' && result.olderCursor).toBeTruthy()
      expect(queries.at(-1)).not.toMatch(/row_number|count\(/i)
      prepare.mockRestore()
    },
  )

  test('a full 50-thread panel uses two bounded indexed message batches', async () => {
    let access
    for (let i = 0; i < 50; i++) access = await seedHistory(8, `panel-${i}`)
    const database = d1DatabaseFor(fixture.db)!
    const batch = vi.spyOn(database, 'batch')
    const prepare = vi.spyOn(fixture.sqlite, 'prepare')
    const threads = await loadCommentThreads(fixture.db, access!, viewerUser)
    expect(threads).toHaveLength(50)
    expect(
      threads.every(
        (thread) =>
          thread.messages.length === 4 &&
          thread.replyCount === 7 &&
          thread.olderCursor,
      ),
    ).toBe(true)
    expect(batch).toHaveBeenCalledTimes(2)
    expect(batch.mock.calls.map(([statements]) => statements.length)).toEqual([
      25, 25,
    ])
    const queries = prepare.mock.calls
      .map(([query]) => query)
      .filter((query) => query.includes('"comment_messages"."body"'))
    expect(queries).toHaveLength(50)
    for (const query of queries) {
      expect(query).toContain('limit ?')
      expect(query).not.toMatch(/row_number|count\(/i)
      // Bind values do not affect the selected indexed query plan.
      const plan = fixture.sqlite
        .prepare(`EXPLAIN QUERY PLAN ${query}`)
        .all('panel-0', 1, 'panel-0', 'panel-0', 1, 4)
      expect(JSON.stringify(plan)).toContain('comment_messages_thread_tuple')
      expect(JSON.stringify(plan)).not.toMatch(/SCAN comment_messages/)
    }
    batch.mockRestore()
    prepare.mockRestore()
  })

  test('keyset pages handle ties, deleted cursor rows and concurrent additions without duplicates', async () => {
    const access = await seedHistory(105)
    const [initial] = await loadCommentThreads(fixture.db, access, viewerUser)
    const cursor = initial!.olderCursor!
    await fixture.db
      .deleteFrom('comment_messages')
      .where('id', '=', 'history-0102')
      .execute()
    const first = await loadCommentThreadPage(
      fixture.db,
      access,
      viewerUser,
      'history',
      { before: cursor },
    )
    expect(first.kind).toBe('ok')
    if (first.kind !== 'ok') throw new Error('page failed')
    expect(first.thread.messages).toHaveLength(51)
    expect(first.thread.messages[1]!.id).toBe('history-0052')
    expect(first.thread.messages.at(-1)?.id).toBe('history-0101')
    await replyToCommentThread(
      fixture.db,
      access,
      viewerUser,
      'history',
      'Concurrent reply',
    )
    await fixture.db
      .deleteFrom('comment_messages')
      .where('id', '=', 'history-0052')
      .execute()
    await fixture.db
      .deleteFrom('comment_messages')
      .where('id', '=', 'history-0020')
      .execute()
    const second = await loadCommentThreadPage(
      fixture.db,
      access,
      viewerUser,
      'history',
      { before: first.thread.olderCursor! },
    )
    if (second.kind !== 'ok') throw new Error('page failed')
    expect(second.thread.messages).toHaveLength(51)
    expect(second.thread.messages[1]!.id).toBe('history-0001')
    expect(second.thread.messages.at(-1)?.id).toBe('history-0051')
    expect(second.thread.olderCursor).toBeNull()
    expect(
      new Set(
        [
          ...first.thread.messages.slice(1),
          ...second.thread.messages.slice(1),
        ].map((message) => message.id),
      ).size,
    ).toBe(100)
  })

  test('refuses malformed, cross-thread and oversized pages after verifying the thread', async () => {
    const access = await seedHistory(10)
    const otherCursor = messageCursor('other', {
      id: 'history-0004',
      createdAt: '2026-05-28T00:00:00.000Z',
    })
    for (const request of [
      { before: 'not-a-cursor' },
      { before: otherCursor },
      { before: otherCursor, limit: 51 },
    ]) {
      expect(
        (
          await loadCommentThreadPage(
            fixture.db,
            access,
            viewerUser,
            'history',
            request,
          )
        ).kind,
      ).toBe('invalid-page')
      expect(
        (
          await loadCommentThreadPage(
            fixture.db,
            access,
            viewerUser,
            'missing',
            request,
          )
        ).kind,
      ).toBe('not-found')
    }
    expect(
      (
        await loadCommentThreadPage(
          fixture.db,
          { ...access, shareableId: 'other-artifact' },
          viewerUser,
          'history',
          { before: 'invalid' },
        )
      ).kind,
    ).toBe('not-found')
    const around = await loadCommentThreadPage(
      fixture.db,
      access,
      viewerUser,
      'history',
      { aroundMessageId: 'history-0004', limit: 2 },
    )
    if (around.kind !== 'ok') throw new Error('around page failed')
    expect(around.thread.messages.map((message) => message.id)).toEqual([
      'history-0000',
      'history-0004',
      'history-0005',
    ])
    expect(
      (
        await loadCommentThreadPage(fixture.db, access, viewerUser, 'history', {
          aroundMessageId: 'missing',
        })
      ).kind,
    ).toBe('not-found')
  })

  test.each([
    ['comment_thread_capacity', 'thread-capacity'],
    ['comment_thread_closed', 'closed-thread'],
  ] as const)(
    'requires current state to corroborate %s, and fails closed if confirmation fails',
    async (token, kind) => {
      await seedHistory(kind === 'thread-capacity' ? 500 : 1)
      if (kind === 'closed-thread')
        fixture.sqlite.exec(
          "UPDATE comment_threads SET status = 'resolved' WHERE id = 'history'",
        )
      const error = new Error('D1 batch failed', { cause: new Error(token) })
      const classify = () =>
        commentInsertFailure(fixture.db, 's1', 'history', error)
      expect(await classify()).toEqual({ kind })
      if (kind === 'thread-capacity')
        fixture.sqlite.exec(
          "DELETE FROM comment_messages WHERE id = 'history-0000'",
        )
      else
        fixture.sqlite.exec(
          "UPDATE comment_threads SET status = 'open' WHERE id = 'history'",
        )
      expect(await classify()).toEqual({ kind: 'commit-failed' })
      const query = vi
        .spyOn(fixture.db, 'selectFrom')
        .mockImplementation(() => {
          throw new Error('Confirmation unavailable')
        })
      try {
        expect(await classify()).toEqual({ kind: 'commit-failed' })
        expect(query).toHaveBeenCalledExactlyOnceWith('comment_threads')
        query.mockClear()
        expect(
          await commentInsertFailure(
            fixture.db,
            's1',
            'history',
            new Error('unrelated constraint'),
          ),
        ).toEqual({ kind: 'commit-failed' })
        expect(query).not.toHaveBeenCalled()
      } finally {
        query.mockRestore()
      }
    },
  )

  test('capacity is current stored count, including first-message promotion, with bounded mutation results', async () => {
    const access = await seedHistory(500)
    await seedHistory(1, 'unrelated')
    expect(
      await replyToCommentThread(
        fixture.db,
        access,
        viewerUser,
        'history',
        'Full',
      ),
    ).toEqual({ kind: 'thread-capacity' })
    expect(
      await fixture.db.selectFrom('comment_post_windows').selectAll().execute(),
    ).toEqual([])
    const deleted = await changeComment(fixture.db, access, viewerUser, {
      kind: 'delete',
      messageId: 'history-0000',
    })
    expect(deleted.kind).toBe('ok')
    if (deleted.kind !== 'ok') throw new Error('delete failed')
    expect(deleted.threads).toHaveLength(1)
    expect(deleted.threads[0]!.messages[0]!.id).toBe('history-0001')
    const reply = await replyToCommentThread(
      fixture.db,
      access,
      viewerUser,
      'history',
      'One free slot',
    )
    if (reply.kind !== 'ok') throw new Error('reply failed')
    expect(reply.threads).toHaveLength(1)
    expect(reply.threads[0]!.messageCount).toBe(500)
    expect(reply.threads[0]!.messages).toHaveLength(4)
    expect(reply.changedMessage?.body).toBe('One free slot')
    expect(
      await replyToCommentThread(
        fixture.db,
        access,
        viewerUser,
        'history',
        'Full again',
      ),
    ).toEqual({ kind: 'thread-capacity' })
  })

  test('combines creation/replies in one durable minute allowance and charges admitted failures', async () => {
    const access = await seedHistory(1)
    expect(
      await createCommentThread(fixture.db, access, viewerUser, ' '),
    ).toEqual({ kind: 'invalid-body' })
    for (let i = 0; i < 19; i++) {
      const result =
        i % 2
          ? await createCommentThread(
              fixture.db,
              access,
              viewerUser,
              'New thread',
            )
          : await replyToCommentThread(
              fixture.db,
              access,
              viewerUser,
              'history',
              'Reply',
            )
      expect(result.kind).toBe('ok')
    }
    sqliteRef.failNextBatch = true
    expect(
      await replyToCommentThread(
        fixture.db,
        access,
        viewerUser,
        'history',
        'Failed commit',
      ),
    ).toEqual({ kind: 'commit-failed' })
    expect(
      await replyToCommentThread(
        fixture.db,
        access,
        viewerUser,
        'history',
        'Rate limited',
      ),
    ).toEqual({
      kind: 'rate-limited',
      retry_after_seconds: 60,
      retry_at: '2026-05-29T00:01:00.000Z',
    })
    expect(
      (
        await changeComment(fixture.db, access, viewerUser, {
          kind: 'update',
          messageId: 'history-0000',
          body: 'Edited',
        })
      ).kind,
    ).toBe('ok')
    expect(
      (
        await changeComment(fixture.db, access, viewerUser, {
          kind: 'update',
          threadId: 'history',
          resolved: true,
        })
      ).kind,
    ).toBe('ok')
    expect(
      (
        await changeComment(fixture.db, access, viewerUser, {
          kind: 'update',
          threadId: 'history',
          resolved: false,
        })
      ).kind,
    ).toBe('ok')
    const quota = await fixture.db
      .selectFrom('comment_post_windows')
      .selectAll()
      .where('user_id', '=', viewerUser.id)
      .executeTakeFirstOrThrow()
    expect(quota.admissions).toBe(20)
    expect(
      (
        await replyToCommentThread(
          fixture.db,
          access,
          otherViewerUser,
          'history',
          'Independent actor',
        )
      ).kind,
    ).toBe('ok')
    vi.setSystemTime(new Date('2026-05-29T00:01:00.000Z'))
    expect(
      (
        await replyToCommentThread(
          fixture.db,
          access,
          viewerUser,
          'history',
          'Next minute',
        )
      ).kind,
    ).toBe('ok')
  })

  test('delayed admissions never rewind the durable minute or its retry deadline', async () => {
    await seedHistory(1)
    const now = Date.parse('2100-06-01T00:01:30.000Z')
    const admit = (time: number) =>
      admitCommentPost(fixture.db, viewerUser.id, 's1', time)
    for (let i = 0; i < 18; i++)
      expect(await admit(now)).toEqual({ kind: 'ok' })
    expect(await admit(now - 60_000)).toEqual({ kind: 'ok' })
    expect(await admit(now)).toEqual({ kind: 'ok' })
    expect(await admit(now - 60_000)).toEqual({
      kind: 'rate-limited',
      retry_after_seconds: 90,
      retry_at: '2100-06-01T00:02:00.000Z',
    })
    expect(await admit(now)).toMatchObject({
      kind: 'rate-limited',
      retry_after_seconds: 30,
    })
    const row = await fixture.db
      .selectFrom('comment_post_windows')
      .selectAll()
      .where('user_id', '=', viewerUser.id)
      .where('shareable_id', '=', 's1')
      .executeTakeFirstOrThrow()
    expect(row.minute_start).toBe(now - 30_000)
    expect(row.admissions).toBe(20)
    expect(await admit(now + 30_000)).toEqual({ kind: 'ok' })
    expect(await admit(now)).toEqual({ kind: 'ok' })
    const advanced = await fixture.db
      .selectFrom('comment_post_windows')
      .selectAll()
      .where('user_id', '=', viewerUser.id)
      .where('shareable_id', '=', 's1')
      .executeTakeFirstOrThrow()
    expect(advanced.minute_start).toBe(now + 30_000)
    expect(advanced.admissions).toBe(2)
  })

  test('concurrent admissions stop at 20 and retry rounding is integral', async () => {
    await seedHistory(1)
    const now = Date.parse('2026-05-29T00:00:59.001Z')
    const results = await Promise.all(
      Array.from({ length: 21 }, () =>
        admitCommentPost(fixture.db, viewerUser.id, 's1', now),
      ),
    )
    expect(results.filter((result) => result.kind === 'ok')).toHaveLength(20)
    expect(results.filter((result) => result.kind === 'rate-limited')).toEqual([
      {
        kind: 'rate-limited',
        retry_after_seconds: 1,
        retry_at: '2026-05-29T00:01:00.000Z',
      },
    ])
    fixture.sqlite.exec('DROP TABLE comment_post_windows')
    expect(
      await admitCommentPost(fixture.db, viewerUser.id, 's1', now),
    ).toEqual({ kind: 'commit-failed' })
  })

  test.each(['removed', 'survives', 'uncertain'] as const)(
    'direct message deletion marks only a confirmed removed thread: %s',
    async (outcome) => {
      const access = await loadCommentAccess(fixture.db, viewerUser, 's1')
      const created = await createCommentThread(
        fixture.db,
        access!,
        viewerUser,
        'First',
      )
      if (created.kind !== 'ok') throw new Error('Expected thread')
      if (outcome === 'survives') {
        await replyToCommentThread(
          fixture.db,
          access!,
          viewerUser,
          created.threadId,
          'Reply',
        )
      }
      let restore = () => {}
      if (outcome === 'uncertain') {
        sqliteRef.afterNextBatch = () => {
          const original = fixture.sqlite.prepare.bind(fixture.sqlite)
          const spy = vi
            .spyOn(fixture.sqlite, 'prepare')
            .mockImplementation((query) => {
              if (
                query.startsWith('select') &&
                query.includes('from "comment_threads"')
              )
                throw new Error('Readback unavailable')
              return original(query)
            })
          restore = () => spy.mockRestore()
        }
      }
      try {
        const result = await changeComment(fixture.db, access!, viewerUser, {
          kind: 'delete',
          messageId: created.threads[0]!.messages[0]!.id,
        })
        expect(result.kind).toBe('ok')
        if (outcome === 'removed')
          expect(result).toMatchObject({
            deletedThreadId: created.threadId,
            threads: [],
          })
        else expect(result).not.toHaveProperty('deletedThreadId')
        if (outcome === 'uncertain')
          expect(result).toMatchObject({ refreshRequired: true })
        if (outcome === 'survives' && result.kind === 'ok')
          expect(result.threads).toHaveLength(1)
      } finally {
        restore()
      }
    },
  )

  test('agent post readback preserves collapsed context and omits viewer ambiguity', async () => {
    const result = await postArtifactComment(fixture.db, viewerUser, 's1', {
      body: 'Check this word',
      quote: 'word',
      quoteBefore: 'a  b',
      quoteAfter: ' tail ',
    })
    if (result.kind !== 'ok' || !result.thread)
      throw new Error('expected thread')
    const expected = {
      kind: 'text',
      quoted_text: 'word',
      state: 'orphaned',
      position_state: 'unchecked',
      quote_before: 'a b',
      quote_after: ' tail ',
      version_id: 'v1',
      target_path: '/artifact.html',
    }
    expect(toAgentCommentThread(result.thread).anchor).toEqual(expected)
    const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    expect(
      toAgentCommentThread(
        (await loadCommentThreads(fixture.db, access, viewerUser))[0]!,
      ).anchor,
    ).toEqual(expected)
  })

  test('a committed post stays successful if its advisory readback fails', async () => {
    let restore = () => {}
    sqliteRef.afterNextBatch = () => {
      const original = fixture.sqlite.prepare.bind(fixture.sqlite)
      const spy = vi
        .spyOn(fixture.sqlite, 'prepare')
        .mockImplementation((query) => {
          if (
            query.startsWith('select') &&
            query.includes('from "comment_threads"')
          )
            throw new Error('Readback unavailable')
          return original(query)
        })
      restore = () => spy.mockRestore()
    }
    try {
      const result = await postArtifactComment(fixture.db, viewerUser, 's1', {
        body: 'Committed',
      })
      expect(result.kind).toBe('ok')
      expect(result).toMatchObject({ refreshRequired: true })
    } finally {
      restore()
    }
    expect(
      await fixture.db.selectFrom('comment_messages').select('body').execute(),
    ).toEqual([{ body: 'Committed' }])
    expect(sqliteRef.liveNotifications).toHaveLength(1)
  })

  test('denies comment access when the viewer cannot open the shareable', async () => {
    const strangerAccess = await loadCommentAccess(
      fixture.db,
      strangerUser,
      's1',
    )
    expect(strangerAccess).toBeNull()
  })

  test('uses the DB-authorized Agent context through the final comment access check', async () => {
    const staleSession = {
      ...viewerUser,
      email: 'stale@example.com',
      emailVerified: false,
      workspaceId: 'ws2',
    }
    const authorization = {
      kind: 'agent-read' as const,
      artifactId: 's1',
      viewerUserId: viewerUser.id,
      viewerWorkspaceId: 'ws1',
    }

    await fixture.db
      .updateTable('users')
      .set({ email_verified: 0 })
      .where('id', '=', viewerUser.id)
      .execute()
    await expect(
      loadCommentAccess(fixture.db, staleSession, 's1'),
    ).resolves.toBeNull()
    await expect(
      loadCommentAccess(fixture.db, staleSession, 's1', authorization),
    ).resolves.toMatchObject({
      shareableId: 's1',
      workspaceId: 'ws1',
    })
  })

  describe('PDF page comments', () => {
    async function makePdf() {
      await fixture.db
        .updateTable('shareables')
        .set({ artifact_kind: 'pdf', name: 'deck.pdf' })
        .where('id', '=', 's1')
        .execute()
      await fixture.db
        .updateTable('versions')
        .set({
          artifact_kind: 'pdf',
          entrypoint_path: '/deck.pdf',
          number: 1,
          sha256: 'pdf-bytes-1',
        })
        .where('id', '=', 'v1')
        .execute()
      return (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    }

    async function publishPdf(id: string, minute: number, sha256: string) {
      await fixture.db
        .insertInto('versions')
        .values({
          id,
          number: minute + 1,
          shareable_id: 's1',
          artifact_kind: 'pdf',
          status: 'published',
          entrypoint_path: '/deck.pdf',
          r2_key: `ws1/s1/${id}/deck.pdf`,
          size_bytes: 100,
          sha256,
          created_by_id: ownerUser.id,
          created_at: `2026-05-29T00:0${minute}:00.000Z`,
          published_at: `2026-05-29T00:0${minute}:00.000Z`,
        })
        .execute()
      await fixture.db
        .updateTable('shareables')
        .set({ current_version_id: id })
        .where('id', '=', 's1')
        .execute()
      return (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
    }

    const page12 = {
      kind: 'pdf-page' as const,
      pageNumber: 12,
      versionId: 'v1',
    }

    async function rowCounts() {
      const count = async (
        table: 'comment_threads' | 'comment_messages' | 'comment_anchors',
      ) => (await fixture.db.selectFrom(table).selectAll().execute()).length
      return {
        threads: await count('comment_threads'),
        messages: await count('comment_messages'),
        anchors: await count('comment_anchors'),
      }
    }

    test('stores the viewed page and version, reads it back and keeps replies on the thread', async () => {
      const access = await makePdf()
      const created = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Legend is reversed',
        page12,
      )
      if (created.kind !== 'ok') throw new Error('creation failed')
      expect(created.threads[0]?.subject).toEqual({
        kind: 'pdf-page',
        pageNumber: 12,
        versionId: 'v1',
        versionNumber: 1,
        canNavigate: true,
        navigableVersionId: 'v1',
      })
      expect(
        await fixture.db
          .selectFrom('comment_anchors')
          .select(['page_number', 'version_id', 'quoted_text'])
          .execute(),
      ).toEqual([{ page_number: 12, version_id: 'v1', quoted_text: '' }])

      const reply = await replyToCommentThread(
        fixture.db,
        access,
        otherViewerUser,
        created.threadId,
        'Agreed',
      )
      expect(reply.kind).toBe('ok')
      const [thread] = await loadCommentThreads(fixture.db, access, viewerUser)
      // Both messages share the frozen clock, so their order is a tie.
      expect(thread?.messages.map((message) => message.body).sort()).toEqual([
        'Agreed',
        'Legend is reversed',
      ])
      expect(toAgentCommentThread(thread!).anchor).toEqual({
        kind: 'artifact',
        quoted_text: null,
        state: null,
        page_number: 12,
        version_id: 'v1',
        version_number: 1,
      })
      expect((await rowCounts()).anchors).toBe(1)
    })

    test('accepts any page within the unknown-count bound', async () => {
      const access = await makePdf()
      // Versions keep no page count: a page past a short PDF's end is stored,
      // and the viewer refuses to open it.
      const created = await createCommentThread(
        fixture.db,
        access,
        viewerUser,
        'Far page',
        { ...page12, pageNumber: 100_000 },
      )
      expect(created.kind).toBe('ok')
    })

    test.each([0, -1, 1.5, 100_001, Number.NaN, '12'])(
      'rejects page %s without writing',
      async (pageNumber) => {
        const access = await makePdf()
        const result = await createCommentThread(
          fixture.db,
          access,
          viewerUser,
          'Bad page',
          { ...page12, pageNumber: pageNumber as number },
        )
        expect(result.kind).toBe('invalid-anchor')
        expect(await rowCounts()).toEqual({
          threads: 0,
          messages: 0,
          anchors: 0,
        })
      },
    )

    test('rejects page comments on other artifact kinds', async () => {
      const access = (await loadCommentAccess(fixture.db, viewerUser, 's1'))!
      expect(
        (
          await createCommentThread(
            fixture.db,
            access,
            viewerUser,
            'Page on HTML',
            page12,
          )
        ).kind,
      ).toBe('invalid-anchor')
      expect((await rowCounts()).threads).toBe(0)
    })

    test('a page read on a replaced version, or replaced while posting, is a version conflict', async () => {
      const oldAccess = await makePdf()
      const newAccess = await publishPdf('v2', 1, 'pdf-bytes-2')
      for (const access of [newAccess, oldAccess]) {
        expect(
          (
            await createCommentThread(
              fixture.db,
              access,
              viewerUser,
              'Stale page',
              page12,
            )
          ).kind,
        ).toBe('version-conflict')
      }
      expect(await rowCounts()).toEqual({
        threads: 0,
        messages: 0,
        anchors: 0,
      })
    })

    test('opens the page only on identical bytes and shows the origin otherwise', async () => {
      const access = await makePdf()
      expect(
        (
          await createCommentThread(
            fixture.db,
            access,
            viewerUser,
            'Page note',
            page12,
          )
        ).kind,
      ).toBe('ok')
      const subject = async (current: typeof access) =>
        (await loadCommentThreads(fixture.db, current, viewerUser))[0]?.subject

      expect(await subject(await publishPdf('v2', 1, 'pdf-bytes-1'))).toEqual({
        kind: 'pdf-page',
        pageNumber: 12,
        versionId: 'v1',
        versionNumber: 1,
        canNavigate: true,
        navigableVersionId: 'v2',
      })
      const changed = await publishPdf('v3', 2, 'pdf-bytes-3')
      expect(await subject(changed)).toEqual({
        kind: 'pdf-page',
        pageNumber: 12,
        versionId: 'v1',
        versionNumber: 1,
        canNavigate: false,
        navigableVersionId: null,
      })
      await fixture.db.deleteFrom('versions').where('id', '=', 'v1').execute()
      expect(await subject(changed)).toEqual({
        kind: 'pdf-page',
        pageNumber: 12,
        versionId: null,
        versionNumber: null,
        canNavigate: false,
        navigableVersionId: null,
      })
    })
  })
})

const ownerUser = makeUser('owner', 'owner@example.com')
const adminUser = makeUser('admin', 'admin@example.com')
const viewerUser = makeUser('viewer', 'viewer@example.com')
const otherViewerUser = makeUser('other', 'other@example.com')
const strangerUser = makeUser('stranger', 'stranger@outside.example')

function makeUser(id: string, email: string): SessionUser {
  return {
    id,
    email,
    emailVerified: true,
    name: id,
    image: null,
    workspaceId: id === 'stranger' ? 'ws2' : 'ws1',
    hd: id === 'stranger' ? 'outside.example' : 'example.com',
    msTenantId: null,
    kind: 'human' as const,
    locale: null,
  }
}

async function seedShareable(db: Kysely<DB>) {
  await db
    .insertInto('workspaces')
    .values([
      {
        id: 'ws1',
        hd: 'example.com',
        name: 'Example',
        created_at: '2026-05-29T00:00:00.000Z',
      },
      {
        id: 'ws2',
        hd: 'outside.example',
        name: 'Outside',
        created_at: '2026-05-29T00:00:00.000Z',
      },
    ])
    .execute()
  await db
    .insertInto('users')
    .values([
      userRow(ownerUser, 'sub-owner'),
      userRow(adminUser, 'sub-admin'),
      userRow(viewerUser, 'sub-viewer'),
      userRow(otherViewerUser, 'sub-other'),
      userRow(strangerUser, 'sub-stranger'),
    ])
    .execute()
  await db
    .insertInto('artifact_containers')
    .values({
      id: 'owner-inbox',
      workspace_id: 'ws1',
      kind: 'inbox',
      owner_user_id: ownerUser.id,
      created_by_id: ownerUser.id,
      name: '未整理',
      description: null,
      archived_at: null,
      created_at: '2026-05-29T00:00:00.000Z',
      updated_at: '2026-05-29T00:00:00.000Z',
    })
    .execute()
  await db
    .insertInto('shareables')
    .values({
      id: 's1',
      workspace_id: 'ws1',
      owner_user_id: ownerUser.id,
      slug: null,
      name: 'artifact.html',
      derived_title: null,
      title_override: null,
      description: null,
      artifact_kind: 'html_page',
      visibility: 'private',
      current_version_id: 'v1',
      container_id: 'owner-inbox',
      created_at: '2026-05-29T00:00:00.000Z',
      updated_at: '2026-05-29T00:00:00.000Z',
      last_accessed_at: null,
    })
    .execute()
  await db
    .insertInto('versions')
    .values({
      id: 'v1',
      shareable_id: 's1',
      artifact_kind: 'html_page',
      status: 'published',
      entrypoint_path: '/artifact.html',
      r2_key: 'ws1/s1/v1/artifact.html',
      size_bytes: 100,
      sha256: 'sha',
      created_by_id: ownerUser.id,
      created_at: '2026-05-29T00:00:00.000Z',
      published_at: '2026-05-29T00:00:00.000Z',
    })
    .execute()
  await db
    .insertInto('shareable_grants')
    .values([
      {
        shareable_id: 's1',
        granted_email: viewerUser.email,
        granted_at: '2026-05-29T00:00:00.000Z',
        granted_by: ownerUser.id,
      },
      {
        shareable_id: 's1',
        granted_email: adminUser.email,
        granted_at: '2026-05-29T00:00:00.000Z',
        granted_by: ownerUser.id,
      },
      {
        shareable_id: 's1',
        granted_email: otherViewerUser.email,
        granted_at: '2026-05-29T00:00:00.000Z',
        granted_by: ownerUser.id,
      },
    ])
    .execute()
}

function userRow(user: SessionUser, sub: string) {
  return {
    id: user.id,
    email: user.email,
    email_verified: 1,
    name: user.name,
    image: null,
    created_at: '2026-05-29T00:00:00.000Z',
    updated_at: '2026-05-29T00:00:00.000Z',
    workspace_id: user.workspaceId,
    locale: null,
  }
}
