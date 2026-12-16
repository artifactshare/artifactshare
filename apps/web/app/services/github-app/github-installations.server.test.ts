import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { hmacSha256 } from '~/lib/hmac'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import type { GitHubAppConfig } from './github-app.server'
import {
  completeGitHubLink,
  listGitHubInstallationsForAdmin,
  receiveGitHubWebhook,
  signGitHubLinkState,
  unlinkGitHubInstallation,
} from './github-installations.server'

const config: GitHubAppConfig = {
  appId: '1',
  slug: 'example-app',
  privateKey: 'unused',
  clientId: 'Iv1.client',
  clientSecret: 'client-secret',
  webhookSecret: 'webhook-secret',
}
const NOW = Date.parse('2026-12-16T00:00:00.000Z')
const admin = { id: 'admin-a', workspaceId: 'workspace-a' }
const member = { id: 'member-a', workspaceId: 'workspace-a' }
const otherAdmin = { id: 'admin-b', workspaceId: 'workspace-b' }

type GitHubInstallationJson = {
  id: number
  account: { login: string; type: string } | null
  suspended_at?: string | null
}

function gitHub(visible: GitHubInstallationJson[]) {
  const calls: string[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    if (url === 'https://github.com/login/oauth/access_token') {
      const body = new URLSearchParams(String(init?.body))
      return body.get('code') === 'good-code' &&
        body.get('client_secret') === config.clientSecret
        ? Response.json({ access_token: 'ghu_user', token_type: 'bearer' })
        : Response.json({ error: 'bad_verification_code' })
    }
    if (url.startsWith('https://api.github.com/user/installations')) {
      const auth = new Headers(init?.headers).get('authorization')
      if (auth !== 'Bearer ghu_user') return new Response('', { status: 401 })
      return Response.json({
        total_count: visible.length,
        installations: visible,
      })
    }
    return new Response('', { status: 404 })
  }) as typeof fetch
  return { fetcher, calls }
}

const orgInstallation = {
  id: 42,
  account: { login: 'example-org', type: 'Organization' },
  suspended_at: null,
}

describe('GitHub App installation links', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    db = createMigratedInMemoryDb().db
    await seed(db)
  })

  afterEach(async () => {
    await db.destroy()
  })

  async function link(
    actor: { id: string; workspaceId: string },
    options: {
      state?: string
      code?: string
      installationId?: number
      visible?: GitHubInstallationJson[]
      now?: number
    } = {},
  ) {
    const github = gitHub(options.visible ?? [orgInstallation])
    const result = await completeGitHubLink({
      db,
      config,
      actor,
      installationId: options.installationId ?? 42,
      state: options.state ?? (await signGitHubLinkState(config, actor, NOW)),
      code: options.code ?? 'good-code',
      fetcher: github.fetcher,
      now: () => options.now ?? NOW + 1000,
    })
    return { result, calls: github.calls }
  }

  const rows = () => db.selectFrom('github_installations').selectAll().execute()

  test('links an installation the admin can access on GitHub', async () => {
    const { result } = await link(admin)

    expect(result).toEqual({ kind: 'linked', accountLogin: 'example-org' })
    await expect(rows()).resolves.toEqual([
      {
        installation_id: 42,
        account_login: 'example-org',
        account_type: 'Organization',
        workspace_id: 'workspace-a',
        linked_by_id: 'admin-a',
        linked_at: new Date(NOW + 1000).toISOString(),
        suspended_at: null,
      },
    ])
    await expect(listGitHubInstallationsForAdmin(db, admin)).resolves.toEqual([
      {
        installationId: 42,
        accountLogin: 'example-org',
        accountType: 'Organization',
        linkedAt: new Date(NOW + 1000).toISOString(),
        linkedByName: 'Admin A',
        suspended: false,
      },
    ])
  })

  test('only workspace admins can list the links', async () => {
    await link(admin)

    await expect(
      listGitHubInstallationsForAdmin(db, admin),
    ).resolves.toHaveLength(1)
    await expect(
      listGitHubInstallationsForAdmin(db, member),
    ).resolves.toBeNull()
    await expect(
      listGitHubInstallationsForAdmin(db, otherAdmin),
    ).resolves.toEqual([])
  })

  test('refuses when the GitHub user cannot see that installation', async () => {
    const { result, calls } = await link(admin, {
      visible: [{ ...orgInstallation, id: 99 }],
    })

    expect(result).toEqual({ kind: 'not-authorized' })
    expect(calls).toContain(
      'https://api.github.com/user/installations?per_page=100&page=1',
    )
    await expect(rows()).resolves.toEqual([])
  })

  test('finds the installation on a later page', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({
      ...orgInstallation,
      id: 1000 + i,
    }))
    const pages = [many, [orgInstallation]]
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('login/oauth'))
        return Response.json({ access_token: 'ghu_user' })
      const page = Number(new URL(url).searchParams.get('page'))
      return Response.json({ installations: pages[page - 1] ?? [] })
    }) as typeof fetch

    const result = await completeGitHubLink({
      db,
      config,
      actor: admin,
      installationId: 42,
      state: await signGitHubLinkState(config, admin, NOW),
      code: 'good-code',
      fetcher,
      now: () => NOW,
    })

    expect(result.kind).toBe('linked')
  })

  test('refuses a code GitHub does not accept', async () => {
    const { result } = await link(admin, { code: 'stolen-code' })

    expect(result).toEqual({ kind: 'github-failed' })
    await expect(rows()).resolves.toEqual([])
  })

  test('refuses a tampered, expired, or foreign state before calling GitHub', async () => {
    const state = await signGitHubLinkState(config, admin, NOW)
    const [body, stateSignature] = state.split('.') as [string, string]
    const forged = Buffer.from(
      JSON.stringify({
        user_id: 'admin-a',
        workspace_id: 'workspace-b',
        exp: NOW + 600_000,
        nonce: 'n',
      }),
    ).toString('base64url')

    const cases = [
      { actor: admin, state: `${forged}.${stateSignature}` },
      { actor: admin, state: `${body}.${stateSignature.slice(1)}x` },
      { actor: admin, state: body },
      { actor: admin, state, now: NOW + 10 * 60 * 1000 + 1 },
      { actor: member, state },
      { actor: otherAdmin, state },
      {
        actor: admin,
        state: await signGitHubLinkState(
          { clientSecret: 'other-secret' },
          admin,
          NOW,
        ),
      },
    ]
    for (const { actor, state: candidate, now } of cases) {
      const { result, calls } = await link(actor, { state: candidate, now })
      expect(result).toEqual({ kind: 'invalid-state' })
      expect(calls).toEqual([])
    }
    await expect(rows()).resolves.toEqual([])
  })

  test('refuses a member who is not a workspace admin', async () => {
    const { result, calls } = await link(member)

    expect(result).toEqual({ kind: 'forbidden' })
    expect(calls).toEqual([])
    await expect(rows()).resolves.toEqual([])
  })

  test('refuses an installation already linked to another workspace', async () => {
    await link(otherAdmin)

    const { result } = await link(admin)

    expect(result).toEqual({ kind: 'in-use' })
    await expect(rows()).resolves.toMatchObject([
      {
        installation_id: 42,
        workspace_id: 'workspace-b',
        linked_by_id: 'admin-b',
      },
    ])
  })

  test('linking again in the same workspace refreshes the account', async () => {
    await link(admin)

    const { result } = await link(admin, {
      visible: [
        {
          ...orgInstallation,
          account: { login: 'renamed-org', type: 'Organization' },
        },
      ],
    })

    expect(result.kind).toBe('linked')
    await expect(rows()).resolves.toMatchObject([
      { installation_id: 42, account_login: 'renamed-org' },
    ])
  })

  test('refuses an account type the link does not support', async () => {
    const { result } = await link(admin, {
      visible: [
        { ...orgInstallation, account: { login: 'ent', type: 'Enterprise' } },
      ],
    })

    expect(result).toEqual({ kind: 'not-authorized' })
  })

  test('unlink removes only this workspace row and only for admins', async () => {
    await link(admin)

    await expect(unlinkGitHubInstallation(db, member, 42)).resolves.toEqual({
      kind: 'forbidden',
    })
    await expect(unlinkGitHubInstallation(db, otherAdmin, 42)).resolves.toEqual(
      { kind: 'not-found' },
    )
    await expect(rows()).resolves.toHaveLength(1)

    await expect(unlinkGitHubInstallation(db, admin, 42)).resolves.toEqual({
      kind: 'ok',
    })
    await expect(rows()).resolves.toEqual([])
  })

  describe('webhooks', () => {
    beforeEach(async () => {
      await link(admin)
    })

    const event = (action: string, extra: object = {}) => ({
      action,
      installation: { id: 42, ...extra },
    })

    async function deliver(
      name: string | null,
      payload: unknown,
      sign: (body: string) => Promise<string | null> = (body) =>
        signature(config.webhookSecret, body),
    ) {
      const body = JSON.stringify(payload)
      const headers = new Headers({ 'content-type': 'application/json' })
      if (name) headers.set('x-github-event', name)
      const signed = await sign(body)
      if (signed) headers.set('x-hub-signature-256', signed)
      const response = await receiveGitHubWebhook(
        db,
        config.webhookSecret,
        new Request('https://example.test/api/github/webhook', {
          method: 'POST',
          headers,
          body,
        }),
      )
      return {
        status: response.status,
        outcome: response.ok
          ? ((await response.json()) as { outcome: string }).outcome
          : null,
      }
    }

    test('rejects a delivery with a bad or missing signature and changes nothing', async () => {
      const before = await rows()
      const forged = [
        (body: string) => signature('wrong-secret', body),
        () => Promise.resolve(null),
        async (body: string) =>
          (await signature(config.webhookSecret, body)).slice(0, -2) + '00',
      ]
      for (const sign of forged) {
        await expect(
          deliver('installation', event('deleted'), sign),
        ).resolves.toEqual({ status: 401, outcome: null })
      }
      await expect(rows()).resolves.toEqual(before)
    })

    test('uninstalling the App unlinks it, and a repeat changes nothing', async () => {
      await expect(deliver('installation', event('deleted'))).resolves.toEqual({
        status: 200,
        outcome: 'unlinked',
      })
      await expect(deliver('installation', event('deleted'))).resolves.toEqual({
        status: 200,
        outcome: 'unlinked',
      })
      await expect(rows()).resolves.toEqual([])
    })

    test('suspend and unsuspend set and clear suspended_at', async () => {
      const at = '2026-12-16T01:00:00Z'
      await deliver('installation', event('suspend', { suspended_at: at }))
      await deliver('installation', event('suspend', { suspended_at: at }))
      await expect(rows()).resolves.toMatchObject([{ suspended_at: at }])
      await expect(
        listGitHubInstallationsForAdmin(db, admin),
      ).resolves.toMatchObject([{ suspended: true }])

      await expect(
        deliver('installation', event('unsuspend')),
      ).resolves.toEqual({ status: 200, outcome: 'unsuspended' })
      await expect(rows()).resolves.toMatchObject([{ suspended_at: null }])
    })

    test('removed repositories and unknown events are accepted and store nothing', async () => {
      const before = await rows()
      for (const [name, payload] of [
        [
          'installation_repositories',
          { action: 'removed', installation: { id: 42 } },
        ],
        ['installation', event('new_permissions_accepted')],
        ['push', { ref: 'refs/heads/main' }],
        ['ping', { zen: 'Keep it logically awesome.' }],
        ['installation', { action: 'deleted' }],
        [null, event('deleted')],
      ] as const) {
        await expect(deliver(name, payload)).resolves.toEqual({
          status: 200,
          outcome: 'ignored',
        })
      }
      await expect(rows()).resolves.toEqual(before)
    })

    describe('push', () => {
      const LATER = '2027-01-01T00:00:00.000Z'
      const sources = {
        main: { ref: 'main' },
        'default-branch': { ref: null },
        feature: { ref: 'feature' },
        tag: { ref: 'v1' },
        'other-repository': { ref: 'main', repository: 'example-org/other' },
        'other-installation': { ref: 'main', installation_id: 43 },
        pinned: { ref: 'main', follows: 0 },
        public: { ref: 'main', installation_id: null },
      } satisfies Record<
        string,
        {
          ref: string | null
          repository?: string
          installation_id?: number | null
          follows?: number
        }
      >

      beforeEach(async () => {
        await db
          .insertInto('github_installations')
          .values({
            installation_id: 43,
            account_login: 'example-org',
            account_type: 'Organization',
            workspace_id: 'workspace-a',
            linked_by_id: admin.id,
            linked_at: '2026-12-01T00:00:00.000Z',
          })
          .execute()
        await seedSkillSources(
          db,
          Object.entries(sources).map(([id, source]) => ({
            shareable_id: id,
            repository: 'Example-Org/Skills',
            installation_id: 42,
            follows: 1,
            next_check_at: LATER,
            ...source,
          })),
        )
      })

      const push = (
        ref: string,
        extra: {
          installation?: number
          default_branch?: string
          deleted?: boolean
        } = {},
      ) => {
        const {
          installation = 42,
          default_branch = 'main',
          deleted = false,
        } = extra
        return {
          ref,
          before: '1'.repeat(40),
          after: '2'.repeat(40),
          deleted,
          repository: { full_name: 'example-org/skills', default_branch },
          installation: { id: installation },
        }
      }

      async function due() {
        const marked = await db
          .selectFrom('skill_sources')
          .select('shareable_id')
          .where('next_check_at', '<', LATER)
          .orderBy('shareable_id')
          .execute()
        return marked.map((row) => row.shareable_id)
      }

      test('a push to the default branch makes its followed folders due, and those following the default branch', async () => {
        await expect(deliver('push', push('refs/heads/main'))).resolves.toEqual(
          { status: 200, outcome: 'checks-due' },
        )
        await expect(due()).resolves.toEqual([
          'default-branch',
          'main',
          'public',
        ])
      })

      test('a push to another branch makes only folders following that branch due', async () => {
        await deliver('push', push('refs/heads/feature'))
        await expect(due()).resolves.toEqual(['feature'])
      })

      test('a push to a branch that is no longer the default leaves the default-branch folders alone', async () => {
        await deliver(
          'push',
          push('refs/heads/main', { default_branch: 'trunk' }),
        )
        await expect(due()).resolves.toEqual(['main', 'public'])
      })

      test('the installation that sent the push matches, and so do folders read without one', async () => {
        await deliver('push', push('refs/heads/main', { installation: 43 }))
        await expect(due()).resolves.toEqual(['other-installation', 'public'])
      })

      test('tags, deleted branches and unknown installations make nothing due', async () => {
        for (const payload of [
          push('refs/tags/v1'),
          push('refs/heads/main', { deleted: true }),
          push('refs/heads/main', { installation: 7 }),
        ]) {
          await deliver('push', payload)
        }
        await expect(due()).resolves.toEqual([])
      })

      test('a forged push makes nothing due', async () => {
        await expect(
          deliver('push', push('refs/heads/main'), (body) =>
            signature('wrong-secret', body),
          ),
        ).resolves.toEqual({ status: 401, outcome: null })
        await expect(due()).resolves.toEqual([])
      })
    })

    describe('access coming back', () => {
      const LATER = '2027-01-01T00:00:00.000Z'

      beforeEach(async () => {
        await seedSkillSources(
          db,
          [
            ['no-app', 'example-org/skills', 'github-app-unavailable'],
            ['not-public', 'Example-Org/private', 'repository-unavailable'],
            ['other-owner', 'someone/skills', 'github-app-unavailable'],
            ['other-problem', 'example-org/skills', 'folder-not-found'],
            ['healthy', 'example-org/skills', null],
          ].map(([id, repository, problem]) => ({
            shareable_id: id!,
            repository: repository!,
            ref: null,
            installation_id: null,
            follows: 1,
            next_check_at: LATER,
            problem,
          })),
        )
      })

      async function due() {
        const marked = await db
          .selectFrom('skill_sources')
          .select('shareable_id')
          .where('next_check_at', '<', LATER)
          .orderBy('shareable_id')
          .execute()
        return marked.map((row) => row.shareable_id)
      }

      test("repositories added to the installation make its owner's waiting folders due", async () => {
        await expect(
          deliver('installation_repositories', event('added')),
        ).resolves.toEqual({ status: 200, outcome: 'checks-due' })
        await expect(due()).resolves.toEqual(['no-app', 'not-public'])
      })

      test('unsuspending makes them due, suspending does not', async () => {
        await deliver('installation', event('suspend'))
        await expect(due()).resolves.toEqual([])
        await deliver('installation', event('unsuspend'))
        await expect(due()).resolves.toEqual(['no-app', 'not-public'])
      })

      test('linking the installation again makes them due', async () => {
        await expect(link(admin)).resolves.toMatchObject({
          result: { kind: 'linked' },
        })
        await expect(due()).resolves.toEqual(['no-app', 'not-public'])
      })
    })

    test('events for an installation nobody linked change nothing', async () => {
      const before = await rows()
      await deliver('installation', {
        action: 'deleted',
        installation: { id: 7 },
      })
      await expect(rows()).resolves.toEqual(before)
    })
  })
})

async function signature(secret: string, body: string) {
  const digest = new Uint8Array(await hmacSha256(secret, body))
  return `sha256=${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

async function seed(db: Kysely<DB>) {
  const now = '2026-12-01T00:00:00.000Z'
  await db
    .insertInto('workspaces')
    .values([
      { id: 'workspace-a', name: 'A', plan: 'free', created_at: now },
      { id: 'workspace-b', name: 'B', plan: 'free', created_at: now },
    ])
    .execute()
  const people = [
    { id: 'admin-a', name: 'Admin A', workspace: 'workspace-a', role: 'admin' },
    {
      id: 'member-a',
      name: 'Member A',
      workspace: 'workspace-a',
      role: 'member',
    },
    { id: 'admin-b', name: 'Admin B', workspace: 'workspace-b', role: 'admin' },
  ] as const
  await db
    .insertInto('users')
    .values(
      people.map((person) => ({
        id: person.id,
        email: `${person.id}@example.test`,
        email_verified: 1,
        name: person.name,
        image: null,
        workspace_id: person.workspace,
        created_at: now,
        updated_at: now,
      })),
    )
    .execute()
  await db
    .insertInto('workspace_members')
    .values(
      people.map((person) => ({
        workspace_id: person.workspace,
        user_id: person.id,
        role: person.role,
        status: 'active' as const,
        created_at: now,
        updated_at: now,
      })),
    )
    .execute()
}

async function seedSkillSources(
  db: Kysely<DB>,
  sources: {
    shareable_id: string
    repository: string
    ref: string | null
    installation_id: number | null
    follows: number
    next_check_at: string
    problem?: string | null
  }[],
) {
  const now = '2026-12-01T00:00:00.000Z'
  await db
    .insertInto('artifact_containers')
    .values({
      id: 'inbox-a',
      workspace_id: 'workspace-a',
      kind: 'inbox',
      owner_user_id: admin.id,
      name: 'Files',
      created_at: now,
      updated_at: now,
    })
    .execute()
  await db
    .insertInto('shareables')
    .values(
      sources.map((source) => ({
        id: source.shareable_id,
        workspace_id: 'workspace-a',
        owner_user_id: admin.id,
        container_id: 'inbox-a',
        name: source.shareable_id,
        artifact_kind: 'skill',
        visibility: 'private' as const,
        created_at: now,
        updated_at: now,
      })),
    )
    .execute()
  await db
    .insertInto('skill_sources')
    .values(
      sources.map((source) => ({
        ...source,
        path: 'skills/notes',
        commit_sha: '1'.repeat(40),
        checked_at: now,
      })),
    )
    .execute()
}
