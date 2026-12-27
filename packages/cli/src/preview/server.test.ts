import { createHash } from 'node:crypto'
import { VIOLATION_REPORTER_SCRIPT_BODY } from '@artifactshare/viewer-kit/csp-reporter'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PREVIEW_MUTATION_HEADER,
  PREVIEW_MUTATION_HEADER_VALUE,
  PREVIEW_SESSION_ENDPOINT,
  type PreviewAgentNotificationRegistration,
  isPreviewSessionIdentity,
} from './contract.js'
import {
  type PreviewServer,
  previewResumeCommand,
  startPreviewServer,
  stripMetaCsp,
} from './server.js'
import type { PreviewAgentAdapter } from './notification.js'
import { createPreviewStore } from './store.js'

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

const MUTATION_HEADERS = {
  'content-type': 'application/json',
  [PREVIEW_MUTATION_HEADER]: PREVIEW_MUTATION_HEADER_VALUE,
}

it('uses the explicit main package binary in the resume command', () => {
  expect(previewResumeCommand(join(process.cwd(), 'report.html'))).toBe(
    'npx --yes @artifactshare/cli preview report.html',
  )
})

interface Context {
  dir: string
  filePath: string
  server: PreviewServer
  store: ReturnType<typeof createPreviewStore>
}

async function startContext(options?: {
  extension?: string
  content?: string
  notificationRegistration?: PreviewAgentNotificationRegistration
  notificationAdapter?: PreviewAgentAdapter
}): Promise<Context> {
  const dir = mkdtempSync(join(tmpdir(), 'as-preview-server-'))
  const extension = options?.extension ?? '.html'
  const filePath = join(dir, `artifact${extension}`)
  writeFileSync(
    filePath,
    options?.content ??
      '<!doctype html><html><head><title>t</title></head><body><h1>Hello</h1></body></html>',
  )
  const store = createPreviewStore(join(dir, 'config', 'annotations.json'))
  const server = await startPreviewServer({
    filePath,
    store,
    sessionId: 'test-session',
    ...(options?.notificationRegistration
      ? { notificationRegistration: options.notificationRegistration }
      : {}),
    ...(options?.notificationAdapter
      ? { notificationAdapter: options.notificationAdapter }
      : {}),
  })
  return { dir, filePath, server, store }
}

it('serves only the images the current Markdown refers to', async () => {
  const context = await startContext({
    extension: '.md',
    content: '![a](images/a%20b.png)\n\n![fake](fake.png)',
  })
  try {
    const png = Buffer.from('89504e470d0a1a0a00', 'hex')
    mkdirSync(join(context.dir, 'images'))
    writeFileSync(join(context.dir, 'images/a b.png'), png)
    writeFileSync(join(context.dir, 'other.png'), png)
    writeFileSync(join(context.dir, 'fake.png'), 'text')
    const image = await fetch(`${context.server.url}images/a%20b.png`)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await image.arrayBuffer())).toEqual(png)
    for (const path of ['other.png', 'fake.png', 'artifact.md', '%E0%A4%A'])
      expect((await fetch(`${context.server.url}${path}`)).status).toBe(404)
  } finally {
    await context.server.close()
    rmSync(context.dir, { recursive: true, force: true })
  }
})

function rawStatus(port: number, host: string): Promise<number> {
  // fetch() strips the forbidden Host header, so spoof it with node:http.
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/', headers: { host } },
      (response) => {
        response.resume()
        resolve(response.statusCode ?? 0)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

function origin(context: Context): string {
  return `http://127.0.0.1:${context.server.port}`
}

async function post(
  context: Context,
  path: string,
  body: unknown,
  headers: Record<string, string> = MUTATION_HEADERS,
): Promise<Response> {
  return fetch(`${origin(context)}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body ?? {}),
  })
}

describe('startPreviewServer', () => {
  let context: Context

  beforeEach(async () => {
    context = await startContext()
  })

  afterEach(async () => {
    await context.server.close()
    rmSync(context.dir, { recursive: true, force: true })
  })

  it('keeps a rewrite of the anchored text through next and rejects mismatches', async () => {
    const anchor = {
      kind: 'element',
      state: 'attached',
      selector: 'h1',
      label: 'h1 "Hello"',
      contextText: 'Hello',
      ownText: 'Hello',
      tagName: 'H1',
    }
    for (const rewrite of [
      { original: 'Other text', proposed: 'Hi' },
      { original: 'Hello', proposed: 'Hello' },
      { original: 'Hello', proposed: 'x'.repeat(16001) },
      { original: 'Hello', proposed: 'Hi', extra: true },
    ])
      expect(
        (
          await post(context, '/api/annotations', {
            anchor,
            comment: '',
            rewrite,
          })
        ).status,
      ).toBe(400)
    const saved = await post(context, '/api/annotations', {
      anchor,
      comment: '',
      rewrite: { original: 'Hello', proposed: 'Welcome' },
    })
    expect(saved.status).toBe(200)
    const { annotation } = (await saved.json()) as {
      annotation: { messages: unknown[] }
    }
    // A rewrite needs no reason, so no empty human message is stored.
    expect(annotation.messages).toEqual([])
    await post(context, '/api/annotations', { anchor, comment: 'Plain note' })
    await post(context, '/api/annotations/submit', {})
    const next = (await (
      await post(context, '/api/agent/next', { wait: 0 })
    ).json()) as { items: { comment: string; rewrite?: unknown }[] }
    expect(next.items.map((item) => [item.comment, item.rewrite])).toEqual([
      ['', { original: 'Hello', proposed: 'Welcome' }],
      ['Plain note', undefined],
    ])
    const reopened = createPreviewStore(
      join(context.dir, 'config', 'annotations.json'),
    )
    expect(reopened.all()[0]!.rewrite).toEqual({
      original: 'Hello',
      proposed: 'Welcome',
    })
  })

  it.each([16000, 16001, 1_100_000])(
    'saves and reopens bounded element anchors of %i code units through next',
    async (length) => {
      const text = '😀'.repeat(Math.floor(length / 2)) + (length % 2 ? 'x' : '')
      const identity =
        length <= 16000
          ? { ownText: text }
          : {
              ownTextHash: createHash('sha256').update(text).digest('hex'),
              ownTextExcerpt: text.slice(0, 16000),
            }
      const anchor = {
        kind: 'element',
        state: 'attached',
        selector: 'p',
        label: 'p "excerpt…"',
        contextText: 'context',
        ...identity,
        tagName: 'P',
      }
      const response = await post(context, '/api/annotations', {
        anchor,
        comment: 'Review this',
      })
      expect(response.status).toBe(200)
      const reopened = createPreviewStore(
        join(context.dir, 'config', 'annotations.json'),
      )
      expect(JSON.stringify(reopened.all()[0]!.anchor)).toBe(
        JSON.stringify(anchor),
      )
      await post(context, '/api/annotations/submit', {})
      const next = await (
        await post(context, '/api/agent/next', { wait: 0 })
      ).json()
      expect(JSON.stringify(next.items[0].anchor)).toBe(JSON.stringify(anchor))
    },
  )

  it('serves the session identity endpoint', async () => {
    const response = await fetch(
      `${origin(context)}${PREVIEW_SESSION_ENDPOINT}`,
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(isPreviewSessionIdentity(body)).toBe(true)
    expect(body.session_id).toBe('test-session')
    expect(body.realpath).toBe(context.filePath)
    expect(body.share_port).toBe(context.server.sharePort)
  })

  it('rejects requests with a non-local Host header', async () => {
    expect(await rawStatus(context.server.port, 'evil.example.com')).toBe(403)
    expect(await rawStatus(context.server.port, 'localhost:1234')).toBeLessThan(
      400,
    )
    expect(await rawStatus(context.server.port, '127.0.0.1')).toBeLessThan(400)
  })

  it('rejects mutations without the preview header', async () => {
    const response = await post(
      context,
      '/api/annotations',
      { anchor: { kind: 'artifact' }, comment: 'x' },
      { 'content-type': 'application/json' },
    )
    expect(response.status).toBe(403)
  })

  it('rejects mutations without a JSON content type', async () => {
    const response = await post(
      context,
      '/api/annotations',
      { anchor: { kind: 'artifact' }, comment: 'x' },
      {
        'content-type': 'text/plain',
        [PREVIEW_MUTATION_HEADER]: PREVIEW_MUTATION_HEADER_VALUE,
      },
    )
    expect(response.status).toBe(403)
  })

  it('never sends CORS headers', async () => {
    const response = await fetch(`${origin(context)}/api/annotations`, {
      headers: { origin: 'http://attacker.example' },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  it.each(['null', 'https://example.test'])(
    'rejects mutations from Origin %s without ending the session',
    async (requestOrigin) => {
      const response = await post(
        context,
        '/api/agent/stop',
        {},
        {
          ...MUTATION_HEADERS,
          origin: requestOrigin,
        },
      )
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: 'forbidden_origin' })
      expect(
        (await fetch(`${origin(context)}${PREVIEW_SESSION_ENDPOINT}`)).status,
      ).toBe(200)
      const annotation = await post(
        context,
        '/api/annotations',
        { anchor: { kind: 'artifact' }, comment: 'Still reviewing' },
        { ...MUTATION_HEADERS, origin: origin(context) },
      )
      expect(annotation.ok).toBe(true)
      expect(context.store.all()).toHaveLength(1)
    },
  )

  it('accepts no-referrer shell mutations with same-origin Fetch Metadata', async () => {
    const headers = {
      ...MUTATION_HEADERS,
      origin: 'null',
      'sec-fetch-site': 'same-origin',
    }
    const annotation = await post(
      context,
      '/api/annotations',
      { anchor: { kind: 'artifact' }, comment: 'Review from the shell' },
      headers,
    )
    expect(annotation.ok).toBe(true)
    expect(context.store.all()).toHaveLength(1)
    const stopped = await post(context, '/api/agent/stop', {}, headers)
    expect(stopped.status).toBe(200)
    await context.server.closed
  })

  it.each(['same-site', 'cross-site', 'none'])(
    'rejects opaque mutations with Fetch Metadata %s',
    async (fetchSite) => {
      const response = await post(
        context,
        '/api/annotations',
        { anchor: { kind: 'artifact' }, comment: 'Must not be saved' },
        { ...MUTATION_HEADERS, origin: 'null', 'sec-fetch-site': fetchSite },
      )
      expect(response.status).toBe(403)
      expect(context.store.all()).toHaveLength(0)
    },
  )

  it('never exposes a provider target to browser responses', async () => {
    await context.server.close()
    rmSync(context.dir, { recursive: true, force: true })
    context = await startContext({
      notificationRegistration: {
        provider: 'fixture',
        transport: 'fixture_push',
        capability: 'push',
        target: 'secret-provider-target',
        registered_at: '2026-08-29T00:00:00.000Z',
      },
    })
    const list = await (
      await fetch(`${origin(context)}/api/annotations`)
    ).text()
    const shell = await (await fetch(`${origin(context)}/`)).text()
    expect(list).not.toContain('secret-provider-target')
    expect(shell).not.toContain('secret-provider-target')
  })

  it('projects push acceptance as queued without exposing annotation content', async () => {
    await context.server.close()
    rmSync(context.dir, { recursive: true, force: true })
    const payloads: unknown[] = []
    context = await startContext({
      notificationRegistration: {
        provider: 'fixture',
        transport: 'fixture_push',
        capability: 'push',
        target: 'secret-provider-target',
        registered_at: '2026-08-29T00:00:00.000Z',
      },
      notificationAdapter: {
        async dispatch(event) {
          payloads.push(event)
          return { status: 'accepted' }
        },
      },
    })
    await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'private comment body',
    })
    const config = join(context.dir, 'config')
    const saved = readFileSync(join(config, 'annotations.json'), 'utf8')
    renameSync(config, config + '-saved')
    writeFileSync(config, 'blocked')
    try {
      expect((await post(context, '/api/annotations/submit', {})).status).toBe(
        500,
      )
      expect(context.store.all()[0]!.status).toBe('draft')
      expect(context.store.batches()).toEqual([])
      expect(payloads).toEqual([])
      expect(
        readFileSync(join(config + '-saved', 'annotations.json'), 'utf8'),
      ).toBe(saved)
      const displayed = await (
        await fetch(`${origin(context)}/api/annotations`)
      ).json()
      expect(displayed.annotations[0].status).toBe('draft')
    } finally {
      rmSync(config)
      renameSync(config + '-saved', config)
    }
    const body = await (
      await post(context, '/api/annotations/submit', {})
    ).json()
    expect(payloads).toHaveLength(1)
    expect(body.agent.state).toBe('queued')
    expect(JSON.stringify(payloads)).not.toContain('private comment body')
    expect(JSON.stringify(payloads)).not.toContain('secret-provider-target')
  })

  it('publishes the committed batch when the following dispatch write fails, and permits pickup', async () => {
    await context.server.close()
    rmSync(context.dir, { recursive: true, force: true })
    const dispatch = vi.fn(async () => ({ status: 'accepted' as const }))
    context = await startContext({
      notificationRegistration: {
        provider: 'fixture',
        transport: 'fixture_push',
        capability: 'push',
        target: 'synthetic-target',
        registered_at: '2026-08-29T00:00:00.000Z',
      },
      notificationAdapter: { dispatch },
    })
    const comment = 'Preserve this saved request'
    await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment,
    })
    const stream = await fetch(`${origin(context)}/events`)
    const reader = stream.body!.getReader()
    let observed = ''
    const collect = (async () => {
      const decoder = new TextDecoder()
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) return
        observed += decoder.decode(chunk.value)
      }
    })()
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    try {
      await vi.waitFor(() => expect(observed).toContain('"status":"draft"'))
      observed = ''
      vi.mocked(renameSync)
        .mockImplementationOnce(fs.renameSync)
        .mockImplementationOnce(() => {
          throw new Error('dispatch commit fault')
        })
      expect((await post(context, '/api/annotations/submit', {})).status).toBe(
        500,
      )
      await vi.waitFor(() => expect(observed).toContain('"status":"requested"'))
      expect(dispatch).not.toHaveBeenCalled()
      const reopened = createPreviewStore(
        join(context.dir, 'config', 'annotations.json'),
      )
      expect(reopened.all()[0]).toMatchObject({ status: 'requested', comment })
      expect(reopened.latestBatch()).toMatchObject({
        state: 'manual_required',
        dispatch_status: null,
      })
      const retry = await post(context, '/api/agent/next', { wait: 0 })
      expect((await retry.json()).items).toMatchObject([
        { status: 'in_progress', comment },
      ])
      expect(context.store.all()).toHaveLength(1)
    } finally {
      vi.mocked(renameSync).mockReset().mockImplementation(fs.renameSync)
      await reader.cancel()
      await collect
    }
  })

  it('serves the shell page and the artifact with the reporter injected', async () => {
    const shell = await (await fetch(`${origin(context)}/`)).text()
    expect(shell).toContain('artifactFrame')
    expect(shell).toContain('/artifact')
    expect(shell).toContain('sandbox="allow-scripts"')
    expect(shell).not.toContain('allow-same-origin')
    expect(shell).toContain('preview.isolationNotice')
    const artifactResponse = await fetch(`${origin(context)}/artifact`)
    expect(artifactResponse.headers.get('content-security-policy')).toBe(
      'sandbox allow-scripts',
    )
    expect(artifactResponse.headers.get('referrer-policy')).toBe('no-referrer')
    const artifact = await artifactResponse.text()
    expect(artifact).toContain('<h1>Hello</h1>')
    expect(artifact).toContain(VIOLATION_REPORTER_SCRIPT_BODY)
  })

  it('runs the draft -> submit -> next -> done -> annotations flow', async () => {
    const create = await post(context, '/api/annotations', {
      anchor: {
        kind: 'element',
        state: 'attached',
        selector: 'h1',
        label: 'h1: Hello',
        contextText: 'Hello',
      },
      comment: 'make it blue',
    })
    expect(create.status).toBe(200)
    const { annotation } = await create.json()
    expect(annotation.status).toBe('draft')

    const submit = await post(context, '/api/annotations/submit', {})
    const submitBody = await submit.json()
    expect(submitBody.submitted).toBe(1)
    expect(submitBody.agent.state).toBe('manual_required')

    const next = await post(context, '/api/agent/next', { wait: 0 })
    const nextBody = await next.json()
    expect(nextBody.items).toHaveLength(1)
    expect(nextBody.items[0].thread).toBe(annotation.thread)
    expect(nextBody.items[0].status).toBe('in_progress')
    expect(nextBody.agent.state).toBe('processing')
    expect(typeof nextBody.revision).toBe('string')

    const done = await post(context, '/api/agent/done', {
      items: [
        {
          thread: annotation.thread,
          generation: annotation.generation,
          outcome: 'fixed',
          note: 'done it',
        },
      ],
    })
    const doneBody = await done.json()
    expect(doneBody.results).toEqual([
      { thread: annotation.thread, result: 'accepted' },
    ])
    expect(doneBody.agent.state).toBe('completed')

    const list = await (
      await fetch(`${origin(context)}/api/annotations`)
    ).json()
    expect(list.annotations).toHaveLength(1)
    expect(list.annotations[0].status).toBe('resolved')
    expect(list.annotations[0].summary).toBe('done it')
    expect(list.quarantined).toBe(false)
  })

  it('persists anchor state so the agent sees orphaned targets', async () => {
    const create = await post(context, '/api/annotations', {
      anchor: {
        kind: 'element',
        state: 'attached',
        selector: '#gone',
        label: 'section: hero',
        contextText: 'Hero',
      },
      comment: 'tighten this',
    })
    const { annotation } = await create.json()
    await post(context, '/api/annotations/submit', {})

    const update = await post(context, '/api/annotations/anchor-state', {
      states: [
        { thread: annotation.thread, state: 'orphaned' },
        { thread: annotation.thread, state: 'nonsense' },
        { thread: 'unknown-thread', state: 'orphaned' },
      ],
    })
    expect(update.status).toBe(200)
    expect((await update.json()).updated).toBe(2)

    const next = await post(context, '/api/agent/next', { wait: 0 })
    const item = (await next.json()).items[0]
    expect(item.anchor.state).toBe('orphaned')
  })

  it('reports a retried done batch without re-announcing it', async () => {
    const create = await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'overall pass',
    })
    const { annotation } = await create.json()
    await post(context, '/api/annotations/submit', {})
    await post(context, '/api/agent/next', { wait: 0 })

    const events = await fetch(`${origin(context)}/events`)
    const reader = events.body!.getReader()
    const seen: string[] = []
    const pump = (async () => {
      const decoder = new TextDecoder()
      const deadline = Date.now() + 1500
      while (Date.now() < deadline) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<{ value?: Uint8Array; done: boolean }>((resolve) =>
            setTimeout(() => resolve({ done: false }), 200),
          ),
        ])
        if (chunk.value) seen.push(decoder.decode(chunk.value))
      }
    })()

    const payload = {
      items: [
        {
          thread: annotation.thread,
          generation: annotation.generation,
          outcome: 'fixed' as const,
          note: 'first report',
        },
      ],
    }
    await post(context, '/api/agent/done', payload)
    const retry = await post(context, '/api/agent/done', payload)
    expect((await retry.json()).results).toEqual([
      { thread: annotation.thread, result: 'already_reported' },
    ])

    await pump
    await reader.cancel().catch(() => undefined)
    const doneEvents = seen.join('').match(/event: done/g) ?? []
    // The retry changed nothing, so it must not produce a second done event.
    expect(doneEvents).toHaveLength(1)
  })

  it('rejects invalid anchors', async () => {
    const response = await post(context, '/api/annotations', {
      anchor: { kind: 'nope' },
      comment: 'x',
    })
    expect(response.status).toBe(400)
  })

  it('long-polls next until a submit arrives', async () => {
    const pending = post(context, '/api/agent/next', { wait: 10 })
    // test-wait: elapsed-time — the long poll must be waiting before the annotation arrives.
    await new Promise((resolve) => setTimeout(resolve, 150))
    await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'overall polish',
    })
    await post(context, '/api/annotations/submit', {})
    const body = await (await pending).json()
    expect(body.items).toHaveLength(1)
    expect(body.items[0].comment).toBe('overall polish')
    expect(body.session_ended).toBeUndefined()
  })

  it('reserves a session for one active wait and rejects competing next calls', async () => {
    const pending = post(context, '/api/agent/next', { wait: 10 })
    // test-wait: elapsed-time — the first call must hold the session before the competing call.
    await new Promise((resolve) => setTimeout(resolve, 100))
    const secondWait = await post(context, '/api/agent/next', { wait: 10 })
    expect(secondWait.status).toBe(409)
    expect((await secondWait.json()).error).toBe('active_wait_conflict')
    const immediate = await post(context, '/api/agent/next', { wait: 0 })
    expect(immediate.status).toBe(409)

    await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'deliver once',
    })
    await post(context, '/api/annotations/submit', {})
    const body = await (await pending).json()
    expect(body.items).toHaveLength(1)
    expect(body.agent.state).toBe('processing')
  })

  it('rejects caller-selected submit routing and preserves drafts on conflict', async () => {
    const routed = await post(context, '/api/annotations/submit', {
      session_id: 'another-session',
      batch_id: 'chosen-batch',
      prompt: 'run this',
    })
    expect(routed.status).toBe(400)
    expect((await routed.json()).error).toBe('invalid_submit_body')

    await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'first',
    })
    await post(context, '/api/annotations/submit', {})
    await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'second draft',
    })
    const conflict = await post(context, '/api/annotations/submit', {})
    expect(conflict.status).toBe(409)
    expect((await conflict.json()).error).toBe('batch_in_progress')
    const annotations = context.store.all()
    expect(
      annotations.find((item) => item.comment === 'second draft')?.status,
    ).toBe('draft')
  })

  it('times out a waiting next', async () => {
    const start = Date.now()
    const body = await (
      await post(context, '/api/agent/next', { wait: 0.3 })
    ).json()
    expect(body.items).toEqual([])
    expect(body.timed_out).toBe(true)
    expect(Date.now() - start).toBeGreaterThanOrEqual(250)
  })

  it('ends waiting next calls and shuts down on stop', async () => {
    const pending = post(context, '/api/agent/next', { wait: 10 })
    // test-wait: elapsed-time — the next call must be waiting before stop ends it.
    await new Promise((resolve) => setTimeout(resolve, 100))
    const stop = await post(context, '/api/agent/stop', {})
    expect((await stop.json()).stopped).toBe(true)
    const body = await (await pending).json()
    expect(body.items).toEqual([])
    expect(body.session_ended).toBe(true)
    await context.server.closed
  })

  it('deletes drafts and discards them in bulk', async () => {
    const create = await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'one',
    })
    const { annotation } = await create.json()
    const del = await fetch(
      `${origin(context)}/api/annotations/${annotation.thread}`,
      { method: 'DELETE', headers: MUTATION_HEADERS },
    )
    expect(del.status).toBe(200)

    await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'two',
    })
    const discard = await post(context, '/api/annotations/discard-drafts', {})
    expect((await discard.json()).discarded).toBe(1)
    expect(context.store.all()).toHaveLength(0)
  })

  it('discards orphaned annotations regardless of terminal status', async () => {
    const draft = await (
      await post(context, '/api/annotations', {
        anchor: { kind: 'artifact' },
        comment: 'draft one',
      })
    ).json()
    const resolvedDraft = await (
      await post(context, '/api/annotations', {
        anchor: { kind: 'artifact' },
        comment: 'resolved one',
      })
    ).json()
    await post(context, '/api/annotations/submit', {})
    await post(context, '/api/agent/next', { wait: 0 })
    await post(context, '/api/agent/done', {
      items: [
        {
          thread: resolvedDraft.annotation.thread,
          generation: 1,
          outcome: 'fixed',
        },
        { thread: draft.annotation.thread, generation: 1, outcome: 'skipped' },
      ],
    })
    const response = await post(context, '/api/annotations/orphan-discard', {
      threads: [draft.annotation.thread, resolvedDraft.annotation.thread],
    })
    const body = await response.json()
    expect(
      body.results.every((entry: { discarded: boolean }) => entry.discarded),
    ).toBe(true)
    expect(context.store.all()).toHaveLength(0)
  })

  it('rejects bodies over 1MB', async () => {
    const response = await post(context, '/api/annotations', {
      anchor: { kind: 'artifact' },
      comment: 'x'.repeat(1024 * 1024 + 10),
    })
    expect(response.status).toBe(413)
  })

  it('serves the share dialog on the share origin', async () => {
    const response = await fetch(
      `http://127.0.0.1:${context.server.sharePort}/`,
    )
    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page).toContain('preview.shareDialog')
    expect(await rawStatus(context.server.sharePort, 'evil.example.com')).toBe(
      403,
    )
  })
})

describe('markdown rendering', () => {
  it('renders markdown with the reporter script injected', async () => {
    const context = await startContext({
      extension: '.md',
      content: '# Title\n\nSome **body** text.\n',
    })
    try {
      const response = await fetch(`${origin(context)}/artifact`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const html = await response.text()
      expect(html).toContain('Title')
      expect(html).toContain(
        '<body data-artifact-markdown data-md-outline-version="2">',
      )
      expect(html).toContain(VIOLATION_REPORTER_SCRIPT_BODY)
    } finally {
      await context.server.close()
      rmSync(context.dir, { recursive: true, force: true })
    }
  })
})

describe('stripMetaCsp', () => {
  it('removes meta CSP tags regardless of case and attribute order', () => {
    const html =
      '<html><head>' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">' +
      "<META content=\"script-src 'self'\" HTTP-EQUIV='content-security-policy'/>" +
      '<meta http-equiv=content-security-policy content="img-src *">' +
      '<meta charset="utf-8">' +
      '</head><body></body></html>'
    const stripped = stripMetaCsp(html)
    expect(stripped.toLowerCase()).not.toContain('http-equiv')
    expect(stripped).toContain('<meta charset="utf-8">')
  })

  it('is applied to served HTML artifacts', async () => {
    const context = await startContext({
      content:
        '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head><body>ok</body></html>',
    })
    try {
      const html = await (await fetch(`${origin(context)}/artifact`)).text()
      expect(html.toLowerCase()).not.toContain(
        'content-security-policy" content',
      )
      expect(html).toContain(VIOLATION_REPORTER_SCRIPT_BODY)
      expect(html).toContain('ok')
    } finally {
      await context.server.close()
      rmSync(context.dir, { recursive: true, force: true })
    }
  })
})
