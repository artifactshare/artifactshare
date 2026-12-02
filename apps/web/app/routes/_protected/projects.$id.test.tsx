import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Kysely } from 'kysely'
import { LocaleProvider } from '~/hooks/use-t'
import { sessionUser } from '~/test/auth-fixtures'
import {
  actionArgs as routeActionArgs,
  loaderArgs as routeLoaderArgs,
} from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const dbHolder = vi.hoisted(() => ({ db: null as unknown }))
const hydration = vi.hoisted(() => ({ value: false }))
const projectViewer = () =>
  sessionUser({
    id: 'u1',
    workspaceId: 'w1',
    email: 'u1@example.com',
    name: 'User One',
  })
let viewer = projectViewer()

vi.mock('~/services/db.server', () => ({ createDb: () => dbHolder.db }))
vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('~/lib/feature-flags.server', () => ({}))
vi.mock('~/services/link/link-sharing.server', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('~/services/link/link-sharing.server')
  >()),
  isLinkSharingAllowedByPolicy: async () => false,
}))
vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>()
  return {
    ...actual,
    Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => (
      <a href={to} {...props}>
        {children}
      </a>
    ),
    useFetcher: () => ({ submit: () => {} }),
    useLocation: () => ({ state: null }),
    useViewTransitionState: () => false,
  }
})
vi.mock('~/hooks/use-hydrated', () => ({ useHydrated: () => hydration.value }))
vi.mock('~/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuItem: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuSeparator: () => null,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}))

import ProjectDetail, { action, handle, loader } from './projects.$id'
import { action as shareDefaultsAction } from '../api.projects.$id.share-defaults'
import { renderUnderAppShell } from '~/test/app-shell-page'
import { versionBadgeLabel } from '~/lib/version-badge'
import { ProjectRedesignBody } from './+components/project-redesign-body'
import { MemberDetailActions } from './projects.$id'

type Db = Kysely<DB>

const NOW = '2026-07-29T00:00:00Z'

async function fixture() {
  const f = createMigratedInMemoryDb()
  const db = f.db as Db
  dbHolder.db = db
  await db
    .insertInto('workspaces')
    .values({
      id: 'w1',
      name: 'Workspace',
      hd: null,
      ms_tenant_id: null,
      email_domain: null,
      created_at: '2026-01-01T00:00:00Z',
    })
    .execute()
  for (const id of ['u1', 'u2']) {
    await db
      .insertInto('users')
      .values({
        id,
        email: `${id}@example.com`,
        name: id,
        email_verified: 1,
        image: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        workspace_id: 'w1',
        locale: null,
      })
      .execute()
  }
  await db
    .insertInto('workspace_members')
    .values({
      workspace_id: 'w1',
      user_id: 'u1',
      role: 'owner',
      status: 'active',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    })
    .execute()
  await db
    .insertInto('artifact_containers')
    .values({
      id: 'proj1',
      workspace_id: 'w1',
      kind: 'project',
      owner_user_id: null,
      created_by_id: 'u1',
      name: 'Project',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    })
    .execute()
  return { db }
}

async function insertShareable(
  db: Db,
  id: string,
  {
    containerId = 'proj1',
    owner = 'u1',
    visibility = 'workspace',
    createdAt = '2026-07-01T00:00:00Z',
  }: {
    containerId?: string
    owner?: string
    visibility?: 'workspace' | 'private'
    createdAt?: string
  } = {},
) {
  await db
    .insertInto('shareables')
    .values({
      id,
      workspace_id: 'w1',
      owner_user_id: owner,
      name: `Artifact ${id}`,
      artifact_kind: 'markdown_page',
      visibility,
      container_id: containerId,
      created_at: createdAt,
      updated_at: createdAt,
    })
    .execute()
}

function renderJa(element: ReactNode) {
  return renderToStaticMarkup(
    createElement(LocaleProvider, { locale: 'ja', children: element }),
  )
}

function loaderArgs(projectId = 'proj1') {
  return routeLoaderArgs({
    user: viewer,
    params: { id: projectId },
    url: `https://example.com/projects/${projectId}`,
  })
}

async function privateProject(
  plan: 'free' | 'plus' | 'team',
  externalPosting: 'on' | 'off',
) {
  const { db } = await fixture()
  await db
    .updateTable('workspaces')
    .set({ plan, external_posting_enabled: externalPosting === 'on' ? 1 : 0 })
    .where('id', '=', 'w1')
    .execute()
  await db
    .updateTable('artifact_containers')
    .set({ base_visibility: 'private' })
    .where('id', '=', 'proj1')
    .execute()
  return { db }
}

function saveAudience(body: unknown) {
  return shareDefaultsAction(
    routeActionArgs({
      user: viewer,
      params: { id: 'proj1' },
      request: new Request(
        'https://example.com/api/projects/proj1/share-defaults',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      ),
    }),
  )
}

function actionArgs(intent: string, shareableId: string, projectId = 'proj1') {
  return routeActionArgs({
    user: viewer,
    params: { id: projectId },
    request: new Request(`https://example.com/projects/${projectId}`, {
      method: 'POST',
      body: new URLSearchParams({ intent, shareableId }),
    }),
  })
}

beforeEach(() => {
  hydration.value = false
  viewer = projectViewer()
})

describe('project detail loader', () => {
  test.each(['allowed', 'unverified', 'removed', 'disabled'] as const)(
    'external contributor upload uses live facts: %s',
    async (state) => {
      const { db } = await fixture()
      await db
        .insertInto('workspaces')
        .values({ id: 'w2', name: 'External', created_at: '2026-01-01' })
        .execute()
      await db
        .updateTable('workspaces')
        .set({
          plan: 'team',
          external_posting_enabled: state === 'disabled' ? 0 : 1,
        })
        .where('id', '=', 'w2')
        .execute()
      await db
        .updateTable('artifact_containers')
        .set({
          workspace_id: 'w2',
          created_by_id: 'u2',
          base_visibility: 'private',
        })
        .where('id', '=', 'proj1')
        .execute()
      await db
        .insertInto('project_share_defaults')
        .values({
          id: 'external-grant',
          project_container_id: 'proj1',
          email: 'u1@example.com',
          role: 'contributor',
          created_by_id: 'u2',
          created_at: '2026-01-01',
          updated_at: '2026-01-01',
        })
        .execute()
      if (state === 'unverified')
        await db
          .updateTable('users')
          .set({ email_verified: 0 })
          .where('id', '=', 'u1')
          .execute()
      if (state === 'removed')
        await db
          .insertInto('workspace_members')
          .values({
            workspace_id: 'w2',
            user_id: 'u1',
            role: 'member',
            status: 'removed',
            created_at: '2026-01-01',
            updated_at: '2026-01-01',
          })
          .execute()
      const data = await loader(loaderArgs())
      if (data.access !== 'shared') throw new Error('expected shared access')
      expect(data.canPost).toBe(state === 'allowed')
      await db.destroy()
    },
  )

  test.each(['allowed', 'unverified', 'removed', 'disabled'] as const)(
    'external manager keeps audience while upload uses live facts: %s',
    async (state) => {
      const { db } = await fixture()
      await db
        .insertInto('workspaces')
        .values({ id: 'w2', name: 'External', created_at: '2026-01-01' })
        .execute()
      await db
        .updateTable('workspaces')
        .set({
          plan: 'team',
          external_posting_enabled: 1,
        })
        .where('id', '=', 'w2')
        .execute()
      await db
        .updateTable('artifact_containers')
        .set({
          workspace_id: 'w2',
          created_by_id: 'u2',
          base_visibility: 'private',
        })
        .where('id', '=', 'proj1')
        .execute()
      await db
        .insertInto('project_share_defaults')
        .values({
          id: 'external-grant',
          project_container_id: 'proj1',
          email: 'u1@example.com',
          role: 'manager',
          created_by_id: 'u2',
          created_at: '2026-01-01',
          updated_at: '2026-01-01',
        })
        .execute()
      await db
        .insertInto('project_share_defaults')
        .values({
          id: 'audience-grant',
          project_container_id: 'proj1',
          email: 'viewer@example.com',
          role: 'viewer',
          created_by_id: 'u2',
          created_at: NOW,
          updated_at: NOW,
        })
        .execute()
      if (state === 'disabled') {
        const enabled = await loader(loaderArgs())
        if (enabled.access !== 'shared')
          throw new Error('expected shared access')
        expect(enabled.canPost).toBe(true)
        expect(enabled.canManage).toBe(true)
        expect(enabled.audienceCount).toBe(1)
        await db
          .updateTable('workspaces')
          .set({ external_posting_enabled: 0 })
          .where('id', '=', 'w2')
          .execute()
      }
      if (state === 'unverified')
        await db
          .updateTable('users')
          .set({ email_verified: 0 })
          .where('id', '=', 'u1')
          .execute()
      if (state === 'removed')
        await db
          .insertInto('workspace_members')
          .values({
            workspace_id: 'w2',
            user_id: 'u1',
            role: 'member',
            status: 'removed',
            created_at: '2026-01-01',
            updated_at: '2026-01-01',
          })
          .execute()
      const data = await loader(loaderArgs())
      if (data.access !== 'shared') throw new Error('expected shared access')
      expect(data.canPost).toBe(state === 'allowed')
      expect(data.canManage).toBe(state !== 'disabled')
      expect(data.audienceCount).toBe(state === 'disabled' ? 0 : 1)
      await db.destroy()
    },
  )

  test.each(['creator', 'viewer', 'free-admin', 'plus-admin', 'contributor'])(
    'detail upload eligibility follows placement for %s',
    async (actor) => {
      const { db } = await fixture()
      await db
        .updateTable('artifact_containers')
        .set({
          base_visibility: 'private',
          created_by_id: actor === 'creator' ? 'u1' : 'u2',
        })
        .execute()
      await db
        .updateTable('workspaces')
        .set({ plan: actor === 'plus-admin' ? 'plus' : 'free' })
        .execute()
      await db
        .updateTable('workspace_members')
        .set({ role: actor.endsWith('admin') ? 'admin' : 'member' })
        .execute()
      await db
        .insertInto('project_share_defaults')
        .values({
          id: 'grant',
          project_container_id: 'proj1',
          email: 'u1@example.com',
          role: actor === 'contributor' ? 'contributor' : 'viewer',
          created_by_id: 'u2',
          created_at: '2026-01-01',
          updated_at: '2026-01-01',
        })
        .execute()
      const data = await loader(loaderArgs())
      if (data.access !== 'member') throw new Error('expected member access')
      expect(data.canUpload).toBe(['creator', 'contributor'].includes(actor))
      await db.destroy()
    },
  )

  test('a workspace member outside a private project audience gets 404', async () => {
    const { db } = await fixture()
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'private' })
      .where('id', '=', 'proj1')
      .execute()
    viewer = { ...viewer, id: 'u2', email: 'u2@example.com' }
    await expect(loader(loaderArgs())).rejects.toMatchObject({ status: 404 })

    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'd1',
        project_container_id: 'proj1',
        email: 'u2@example.com',
        role: 'viewer',
        created_by_id: 'u1',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    expect((await loader(loaderArgs())).access).toBe('member')
    await db.destroy()
  })

  const projectWorkspaces = [
    { plan: 'free', externalPosting: 'off' },
    { plan: 'plus', externalPosting: 'off' },
    { plan: 'team', externalPosting: 'off' },
    { plan: 'plus', externalPosting: 'on' },
    { plan: 'team', externalPosting: 'on' },
  ] as const

  test.each(projectWorkspaces)(
    'on $plan with external posting $externalPosting, the creator makes a member a contributor who can then upload',
    async ({ plan, externalPosting }) => {
      const { db } = await privateProject(plan, externalPosting)
      const saved = await saveAudience({
        addEntries: [{ email: 'u2@example.com', role: 'contributor' }],
      })
      expect(saved.status).toBe(200)

      viewer = { ...viewer, id: 'u2', email: 'u2@example.com' }
      const data = await loader(loaderArgs())
      if (data.access !== 'member') throw new Error('expected member access')
      expect(data.canUpload).toBe(true)
      await db.destroy()
    },
  )

  test.each(projectWorkspaces)(
    'on $plan with external posting $externalPosting, a manager edits the audience of a private project',
    async ({ plan, externalPosting }) => {
      const { db } = await privateProject(plan, externalPosting)
      await db
        .insertInto('project_share_defaults')
        .values({
          id: 'manager-grant',
          project_container_id: 'proj1',
          email: 'u2@example.com',
          role: 'manager',
          created_by_id: 'u1',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        })
        .execute()
      viewer = { ...viewer, id: 'u2', email: 'u2@example.com' }

      const data = await loader(loaderArgs())
      if (data.access !== 'member') throw new Error('expected member access')
      expect(data.canEditProject).toBe(true)
      const saved = await saveAudience({
        addEntries: [{ email: 'new@example.com', role: 'contributor' }],
      })
      expect(saved.status).toBe(200)
      await expect(
        db
          .selectFrom('project_share_defaults')
          .select(['email', 'role'])
          .where('email', '=', 'new@example.com')
          .executeTakeFirst(),
      ).resolves.toEqual({ email: 'new@example.com', role: 'contributor' })
      await db.destroy()
    },
  )

  test('returns pins, feed, ranking, and now', async () => {
    const { db } = await fixture()
    await insertShareable(db, 's1')
    const data = await loader(loaderArgs())
    expect(data.projectActivity.pins).toEqual([])
    expect(Array.isArray(data.projectActivity.feed)).toBe(true)
    expect(data.projectActivity.ranking).toEqual([])
    expect(typeof data.projectActivity.now).toBe('string')
  })

  test('loader data never contains the Slack webhook secret', async () => {
    const { db } = await fixture()
    await db
      .insertInto('container_slack_channels')
      .values({
        container_id: 'proj1',
        webhook_url: 'https://hooks.slack.test/secret-loader',
        channel_id: 'C1',
        channel_name: 'general',
        slack_team_id: 'T1',
        slack_team_name: 'Team',
        configuration_url: null,
        created_by: 'u1',
        updated_by: 'u1',
        created_at: '2026-07-01T00:00:00Z',
        updated_at: '2026-07-01T00:00:00Z',
      })
      .execute()
    const data = await loader(loaderArgs())
    expect(data.access).toBe('member')
    if (data.access !== 'member') throw new Error('expected member data')
    expect(data.slackChannel?.channelName).toBe('general')
    // webhook URL は投稿 credential。閲覧者へ serialize される loader data に
    // 実値が混ざらないことを、キー名でなく値そのもので固定する。
    expect(JSON.stringify(data)).not.toContain('hooks.slack.test')
  })

  test("pins hide other users' private shareables from the viewer", async () => {
    const { db } = await fixture()
    await insertShareable(db, 's-vis')
    await insertShareable(db, 's-priv', { owner: 'u2', visibility: 'private' })
    for (const id of ['s-vis', 's-priv']) {
      await db
        .insertInto('project_pins')
        .values({
          container_id: 'proj1',
          shareable_id: id,
          pinned_by_user_id: 'u2',
          created_at: '2026-07-01T00:00:00Z',
        })
        .execute()
    }
    const data = await loader(loaderArgs())
    expect(data.projectActivity.pins.map((p) => p.shareableId)).toEqual([
      's-vis',
    ])
  })
})

describe('shared project pins visibility', () => {
  test('external shared viewer sees neither workspace-only pins, activity nor ranking', async () => {
    const { db } = await fixture()
    await insertShareable(db, 's-project')
    await db
      .updateTable('shareables')
      .set({ visibility: 'project' })
      .where('id', '=', 's-project')
      .execute()
    await insertShareable(db, 's-internal', { visibility: 'workspace' })
    for (const id of ['s-project', 's-internal']) {
      await db
        .insertInto('project_pins')
        .values({
          container_id: 'proj1',
          shareable_id: id,
          pinned_by_user_id: 'u1',
          created_at: '2026-07-01T00:00:00Z',
        })
        .execute()
    }
    // Views inside the ranking's 30-day window, so the ranking has rows to
    // leak. The feed keeps same-day views of two files as two rows.
    const viewedAt = new Date(Date.now() - 60_000).toISOString()
    for (const id of ['s-project', 's-internal'])
      await db
        .insertInto('events')
        .values({
          id: `ev-${id}`,
          workspace_id: 'w1',
          type: 'artifact_viewed',
          shareable_id: id,
          actor_user_id: 'u1',
          subject_id: null,
          created_at: viewedAt,
        })
        .execute()
    await db
      .insertInto('workspaces')
      .values({
        id: 'w2',
        name: 'Other',
        hd: null,
        ms_tenant_id: null,
        email_domain: null,
        created_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    await db
      .insertInto('users')
      .values({
        id: 'u9',
        email: 'guest@partner.example.com',
        name: 'guest',
        email_verified: 1,
        image: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        workspace_id: 'w2',
        locale: null,
      })
      .execute()
    // reserveContributorSlot gives an external contributor an active
    // workspace_members row in the host workspace. The viewer is still
    // outside it: users.workspace_id, not this row, settles the access.
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'w1',
        user_id: 'u9',
        role: 'member',
        status: 'active',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'd9',
        project_container_id: 'proj1',
        email: 'guest@partner.example.com',
        role: 'viewer',
        display_name: null,
        created_by_id: 'u1',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    viewer = {
      ...viewer,
      id: 'u9',
      workspaceId: 'w2',
      email: 'guest@partner.example.com',
    }
    const data = await loader(loaderArgs())
    expect(data.access).toBe('shared')
    expect(data.projectActivity.pins.map((p) => p.shareableId)).toEqual([
      's-project',
    ])
    // The activity and the ranking take the page's access decision, so they
    // hide the host workspace's workspace-visibility file exactly as the
    // pins and the file list do.
    expect([
      ...new Set(data.projectActivity.feed?.map((row) => row.shareableId)),
    ]).toEqual(['s-project'])
    expect(data.projectActivity.ranking.map((row) => row.shareableId)).toEqual([
      's-project',
    ])
  })
})

describe('a person from another workspace in the project audience', () => {
  async function sharedProject(
    role: 'viewer' | 'contributor' | 'manager',
    externalPosting: 'on' | 'off',
  ) {
    const { db } = await fixture()
    await db
      .updateTable('workspaces')
      .set({
        plan: 'team',
        external_posting_enabled: externalPosting === 'on' ? 1 : 0,
      })
      .where('id', '=', 'w1')
      .execute()
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'private' })
      .where('id', '=', 'proj1')
      .execute()
    await insertShareable(db, 's-project')
    await db
      .updateTable('shareables')
      .set({ visibility: 'project' })
      .where('id', '=', 's-project')
      .execute()
    await db
      .insertInto('workspaces')
      .values({ id: 'w2', name: 'Partner', created_at: '2026-01-01' })
      .execute()
    await db
      .insertInto('users')
      .values({
        id: 'u9',
        email: 'guest@partner.example.com',
        name: 'guest',
        email_verified: 1,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        workspace_id: 'w2',
      })
      .execute()
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'guest-grant',
        project_container_id: 'proj1',
        email: 'guest@partner.example.com',
        role,
        created_by_id: 'u1',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    viewer = {
      ...viewer,
      id: 'u9',
      workspaceId: 'w2',
      email: 'guest@partner.example.com',
    }
    return { db }
  }

  test.each([
    { role: 'viewer', externalPosting: 'off' },
    { role: 'viewer', externalPosting: 'on' },
    { role: 'contributor', externalPosting: 'off' },
    { role: 'contributor', externalPosting: 'on' },
    { role: 'manager', externalPosting: 'off' },
    { role: 'manager', externalPosting: 'on' },
  ] as const)(
    'opens the project and its files as a $role with external posting $externalPosting',
    async ({ role, externalPosting }) => {
      const { db } = await sharedProject(role, externalPosting)
      const data = await loader(loaderArgs())
      expect(data.access).toBe('shared')
      expect(data.files.map((file) => file.id)).toEqual(['s-project'])
      await db.destroy()
    },
  )
})

describe('pin action', () => {
  test('member can pin a project file', async () => {
    const { db } = await fixture()
    await insertShareable(db, 's1')
    await expect(action(actionArgs('pin', 's1'))).resolves.toEqual({
      intent: 'pin',
      ok: true,
    })
    const rows = await db.selectFrom('project_pins').selectAll().execute()
    expect(rows.map((r) => r.shareable_id)).toEqual(['s1'])
  })

  test('unpin removes the pin', async () => {
    const { db } = await fixture()
    await insertShareable(db, 's1')
    await action(actionArgs('pin', 's1'))
    await action(actionArgs('unpin', 's1'))
    expect(await db.selectFrom('project_pins').selectAll().execute()).toEqual(
      [],
    )
  })

  // アーカイブ済みプロジェクトは findWorkspaceProject が返さないため、
  // 詳細と同様に 404 になる (現行挙動の踏襲。403 でなく 404)。
  test('archived project rejects pin with 404', async () => {
    const { db } = await fixture()
    await insertShareable(db, 's1')
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: '2026-07-01T00:00:00Z' })
      .where('id', '=', 'proj1')
      .execute()
    await expect(action(actionArgs('pin', 's1'))).rejects.toMatchObject({
      status: 404,
    })
  })

  test('shareable outside the project rejects with 404', async () => {
    const { db } = await fixture()
    await db
      .insertInto('artifact_containers')
      .values({
        id: 'proj2',
        workspace_id: 'w1',
        kind: 'project',
        owner_user_id: null,
        created_by_id: 'u1',
        name: 'Other',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    await insertShareable(db, 's-out', { containerId: 'proj2' })
    await expect(action(actionArgs('pin', 's-out'))).rejects.toMatchObject({
      status: 404,
    })
  })

  test("member cannot pin another user's private file (404)", async () => {
    const { db } = await fixture()
    await insertShareable(db, 's-priv', { owner: 'u2', visibility: 'private' })
    await expect(action(actionArgs('pin', 's-priv'))).rejects.toMatchObject({
      status: 404,
    })
    expect(await db.selectFrom('project_pins').selectAll().execute()).toEqual(
      [],
    )
  })

  test('pin limit returns 400 and keeps the count at 20', async () => {
    const { db } = await fixture()
    for (let i = 0; i < 21; i++) {
      await insertShareable(db, `s${i}`)
    }
    for (let i = 0; i < 20; i++) {
      await db
        .insertInto('project_pins')
        .values({
          container_id: 'proj1',
          shareable_id: `s${i}`,
          pinned_by_user_id: 'u1',
          created_at: '2026-07-01T00:00:00Z',
        })
        .execute()
    }
    await expect(action(actionArgs('pin', 's20'))).rejects.toMatchObject({
      status: 400,
    })
    const rows = await db.selectFrom('project_pins').selectAll().execute()
    expect(rows).toHaveLength(20)
  })

  test('external shared viewer (non-contributor) rejects with 403', async () => {
    const { db } = await fixture()
    await insertShareable(db, 's1', { visibility: 'workspace' })
    await db
      .insertInto('workspaces')
      .values({
        id: 'w2',
        name: 'Other',
        hd: null,
        ms_tenant_id: null,
        email_domain: null,
        created_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    await db
      .insertInto('users')
      .values({
        id: 'u9',
        email: 'guest@partner.example.com',
        name: 'guest',
        email_verified: 1,
        image: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        workspace_id: 'w2',
        locale: null,
      })
      .execute()
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'd1',
        project_container_id: 'proj1',
        email: 'guest@partner.example.com',
        role: 'viewer',
        display_name: null,
        created_by_id: 'u1',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    viewer = {
      ...viewer,
      id: 'u9',
      workspaceId: 'w2',
      email: 'guest@partner.example.com',
    }
    await expect(action(actionArgs('pin', 's1'))).rejects.toMatchObject({
      status: 403,
    })
  })
})

describe('seen / membership intents', () => {
  test('seen action updates last_seen_at while the loader does not', async () => {
    const { db } = await fixture()
    await insertShareable(db, 's1')
    await db
      .insertInto('project_members')
      .values({
        container_id: 'proj1',
        user_id: 'u1',
        joined_at: '2026-01-01T00:00:00Z',
        last_seen_at: '2026-01-01T00:00:00Z',
      })
      .execute()
    await loader(loaderArgs())
    const afterLoader = await db
      .selectFrom('project_members')
      .select('last_seen_at')
      .executeTakeFirst()
    expect(afterLoader?.last_seen_at).toBe('2026-01-01T00:00:00Z')
    await action(actionArgs('seen', ''))
    const afterSeen = await db
      .selectFrom('project_members')
      .select('last_seen_at')
      .executeTakeFirst()
    expect(afterSeen?.last_seen_at).not.toBe('2026-01-01T00:00:00Z')
  })

  test('join and leave intents map membership results', async () => {
    const { db } = await fixture()
    await insertShareable(db, 's1')
    await expect(action(actionArgs('join-project', ''))).resolves.toEqual({
      intent: 'join-project',
      result: 'joined',
    })
    expect(
      await db.selectFrom('project_members').selectAll().execute(),
    ).toHaveLength(1)
    await expect(action(actionArgs('leave-project', ''))).resolves.toEqual({
      intent: 'leave-project',
      result: 'left',
    })
    expect(
      await db.selectFrom('project_members').selectAll().execute(),
    ).toHaveLength(0)
  })
})

describe('versionBadgeLabel (「vN に更新」の境界)', () => {
  const label = (v: number) => `v${v} に更新`
  const base = {
    id: 's1',
    createdTime: '2026-07-01T00:00:00Z',
  }

  test('single version shows no badge', () => {
    expect(
      versionBadgeLabel(
        { ...base, versionCount: 1, latestPublishedAt: NOW } as never,
        NOW,
        label,
      ),
    ).toBeNull()
  })

  test('two versions published 8 days ago shows no badge', () => {
    expect(
      versionBadgeLabel(
        {
          ...base,
          versionCount: 2,
          latestPublishedAt: '2026-07-21T00:00:00Z',
        } as never,
        NOW,
        label,
      ),
    ).toBeNull()
  })

  test('two versions published within 7 days shows the badge', () => {
    expect(
      versionBadgeLabel(
        {
          ...base,
          versionCount: 3,
          latestPublishedAt: '2026-07-23T00:00:00Z',
        } as never,
        NOW,
        label,
      ),
    ).toBe('v3 に更新')
  })
})

describe('ProjectRedesignBody rendering', () => {
  const fileRow = (id: string, createdTime: string) =>
    ({
      id,
      fileName: `${id}.md`,
      derivedTitle: `Artifact ${id}`,
      titleOverride: null,
      renderType: 'markdown_page',
      ownerId: 'u1',
      ownerName: 'User One',
      ownerEmail: 'u1@example.com',
      ownerImage: null,
      ownerInitial: 'U',
      ownerIsExternal: false,
      modifiedTime: createdTime,
      createdTime,
      versionCount: 1,
      latestPublishedAt: null,
      registeredByMe: true,
      visibility: 'workspace',
      viewCount: 3,
      commentCount: 0,
      projectId: null,
      projectName: null,
    }) as never

  const baseProps = {
    projectId: 'proj1',
    pins: [],
    feed: [],
    ranking: [],
    now: NOW,
    canPin: true,
    canUpload: true,
    archived: false,
    onUpload: () => {},
    homeOwnerName: 'Owner',
  }

  test.each([1, 2])(
    'human pin v%s keeps author/time and only labels later versions',
    (number) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime('2026-07-29T02:00:00Z')
      const html = renderJa(
        createElement(ProjectRedesignBody, {
          ...baseProps,
          files: [fileRow('pin', NOW)],
          pins: [
            {
              shareableId: 'pin',
              name: 'Pinned file',
              derivedTitle: null,
              titleOverride: null,
              artifactKind: 'markdown_page',
              latestVersionNumber: number,
              latestPublishedAt: NOW,
              latestAuthorName: 'Author',
              latestAuthorEmail: 'author@example.test',
              latestAuthorImage: null,
              dataUpdatedAt: null,
              createdAt: NOW,
            },
          ],
        }),
      )
      vi.useRealTimers()
      expect(html).toContain('<span>2 時間前</span>')
      expect(html).toContain('>A</span>')
      expect(html.includes(`>v${number}</span>`)).toBe(number >= 2)
    },
  )

  test('zero files render a full-page empty state without pinned section', () => {
    const html = renderJa(
      createElement(ProjectRedesignBody, { ...baseProps, files: [] }),
    )
    expect(html).toContain('ファイルはまだありません')
    expect(html).not.toContain('すぐ開けるように留めておくファイル')
    expect(html).not.toContain('最近のファイル')
  })

  test('files render in created-date descending order with day groups', () => {
    const html = renderJa(
      createElement(ProjectRedesignBody, {
        ...baseProps,
        files: [
          fileRow('older', '2026-07-01T00:00:00Z'),
          fileRow('newer', '2026-07-28T00:00:00Z'),
        ],
      }),
    )
    expect(html.indexOf('Artifact newer')).toBeGreaterThan(-1)
    expect(html.indexOf('Artifact newer')).toBeLessThan(
      html.indexOf('Artifact older'),
    )
    expect(html).not.toContain('すぐ開けるように留めておくファイル')
  })

  // The overview body has its own hydration branch for the date groups, apart
  // from the one on the files subpage, and only the group heading renders as an
  // h3 here. A heading on the server would not match the viewer's time zone.
  const sameDayFiles = [
    fileRow('same-new', '2020-01-15T12:01:00Z'),
    fileRow('same-old', '2020-01-15T12:00:00Z'),
  ]
  const renderSameDayOverview = () =>
    renderJa(
      createElement(ProjectRedesignBody, { ...baseProps, files: sameDayFiles }),
    )
  const dateHeadings = (html: string) =>
    [...html.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1])

  test('before hydration the overview lists every row with no date heading', () => {
    const html = renderSameDayOverview()
    expect(dateHeadings(html)).toEqual([])
    expect(html).toContain('Artifact same-new')
    expect(html).toContain('Artifact same-old')
  })

  test('after hydration the overview heads the day group with the local date', () => {
    hydration.value = true
    const html = renderSameDayOverview()
    const headings = dateHeadings(html)
    expect(headings).toHaveLength(1)
    expect(headings[0]).toContain('2020')
    expect(html).toContain('Artifact same-new')
    expect(html).toContain('Artifact same-old')
  })

  test('archived empty project hides the upload CTA', () => {
    const html = renderJa(
      createElement(ProjectRedesignBody, {
        ...baseProps,
        files: [],
        archived: true,
      }),
    )
    expect(html).toContain(
      'アーカイブ済みのため、新しいファイルは追加できません。',
    )
    expect(html).not.toContain('アップロード')
  })
})

describe('project action menu', () => {
  const props = (overrides: Record<string, unknown> = {}) => ({
    loaderData: {
      project: { id: 'proj1', archivedAt: null },
      projectActivity: { joined: true, participants: { count: 0, top: [] } },
      canEditProject: false,
      ...overrides,
    },
    leaveFetcher: { submit: vi.fn() },
    setOpenDialog: vi.fn(),
    shareDefaultsActionLabel: 'projectShareDefaults.actionEmpty',
    showShareDefaultsAction: false,
  })

  test.each([true, false])(
    'upload action reflects placement eligibility %s',
    (canUpload) => {
      const html = renderJa(
        createElement(MemberDetailActions, props({ canUpload }) as never),
      )
      expect(html.includes('ファイルを追加')).toBe(canUpload)
    },
  )

  test('viewer sees Slack notification menu item without edit permission', () => {
    const html = renderJa(createElement(MemberDetailActions, props() as never))
    expect(html).toContain('Slack 通知')
  })

  test('viewer without edit permission does not see edit, archive, or delete', () => {
    const html = renderJa(createElement(MemberDetailActions, props() as never))
    expect(html).not.toContain('編集')
    expect(html).not.toContain('アーカイブ')
    expect(html).not.toContain('削除')
  })

  test('editor who has not joined still sees edit, archive, and delete', () => {
    const html = renderJa(
      createElement(
        MemberDetailActions,
        props({
          projectActivity: {
            joined: false,
            participants: { count: 0, top: [] },
          },
          canEditProject: true,
        }) as never,
      ),
    )
    expect(html).toContain('編集')
    expect(html).toContain('アーカイブ')
    expect(html).toContain('削除')
  })

  test('joined viewer without edit permission sees the leave action', () => {
    const html = renderJa(createElement(MemberDetailActions, props() as never))
    expect(html).toContain('参加をやめる')
  })

  test('archived project does not show Slack notification menu item', () => {
    const html = renderJa(
      createElement(
        MemberDetailActions,
        props({ project: { id: 'proj1', archivedAt: NOW } }) as never,
      ),
    )
    expect(html).not.toContain('Slack 通知')
  })
})

test.each(['member', 'shared'] as const)(
  '%s project pins omit publisher metadata and preserve human attribution',
  async (access) => {
    const { db } = await fixture()
    try {
      await insertShareable(db, 'scheduled', {
        createdAt: '2026-07-01T00:00:00Z',
      })
      await insertShareable(db, 'other', { createdAt: '2026-07-02T00:00:00Z' })
      await db
        .updateTable('shareables')
        .set({ visibility: 'project' })
        .execute()
      await db
        .insertInto('publisher_clients')
        .values({
          id: 'client1',
          user_id: 'u1',
          workspace_id: 'w1',
          name: 'Reports',
          created_at: NOW,
        })
        .execute()
      await db
        .insertInto('project_pins')
        .values({
          container_id: 'proj1',
          shareable_id: 'scheduled',
          pinned_by_user_id: 'u1',
          created_at: NOW,
        })
        .execute()
      if (access === 'shared') {
        await db
          .insertInto('workspaces')
          .values({ id: 'w2', name: 'Other', created_at: NOW })
          .execute()
        await db
          .updateTable('users')
          .set({ workspace_id: 'w2' })
          .where('id', '=', 'u2')
          .execute()
        await db
          .insertInto('project_share_defaults')
          .values({
            id: 'grant',
            project_container_id: 'proj1',
            email: 'u2@example.com',
            role: 'viewer',
            created_by_id: 'u1',
            created_at: NOW,
            updated_at: NOW,
          })
          .execute()
        viewer = {
          ...viewer,
          id: 'u2',
          workspaceId: 'w2',
          email: 'u2@example.com',
        }
      }
      const publish = async (
        number: number,
        scheduled: boolean,
        publishedAt = NOW,
      ) => {
        const id = `version${number}`
        await db
          .insertInto('versions')
          .values({
            id,
            number,
            shareable_id: 'scheduled',
            artifact_kind: 'markdown_page',
            status: 'published',
            entrypoint_path: '/note.md',
            r2_key: id,
            size_bytes: 1,
            sha256: id,
            created_by_id: 'u1',
            created_by_publisher_client_id: scheduled ? 'client1' : null,
            created_at: publishedAt,
            published_at: publishedAt,
          })
          .execute()
        await db
          .updateTable('shareables')
          .set({ current_version_id: id, updated_at: publishedAt })
          .where('id', '=', 'scheduled')
          .execute()
      }
      const markup = (data: Awaited<ReturnType<typeof loader>>) =>
        renderJa(
          createElement(ProjectRedesignBody, {
            projectId: 'proj1',
            files: data.files,
            pins: data.projectActivity.pins,
            feed: [],
            ranking: [],
            now: NOW,
            canPin: access === 'member',
            canUpload: false,
            archived: false,
            onUpload: () => {},
            homeOwnerName: 'Owner',
          }),
        )
      await publish(1, true)
      const first = await loader(loaderArgs())
      expect(first.access).toBe(access)
      expect(first.files.map((file) => file.id)).toEqual(['other', 'scheduled'])
      expect(first.files.find((file) => file.id === 'scheduled')).toMatchObject(
        {
          modifiedTime: '2026-07-01T00:00:00Z',
          versionCount: 1,
          badgeVersionNumber: 1,
        },
      )
      expect(first.projectActivity.pins).toHaveLength(1)
      expect(first.projectActivity.pins[0]).toMatchObject({
        latestVersionNumber: 0,
        latestPublishedAt: null,
        latestAuthorEmail: null,
      })
      expect(markup(first)).toContain('/a/scheduled')
      expect(markup(first)).not.toContain('時間前')
      expect(markup(first)).not.toContain('<span>v1</span>')
      expect(markup(first)).toContain('データ更新')
      const refreshAt = '2026-07-29T01:00:00Z'
      await publish(2, true, refreshAt)
      const refreshed = await loader(loaderArgs())
      expect(refreshed.projectActivity.pins[0]).toMatchObject({
        latestVersionNumber: 0,
        latestPublishedAt: null,
        latestAuthorEmail: null,
      })
      expect(markup(refreshed)).toContain('データ更新')
      expect(markup(refreshed)).toContain(`dateTime="${refreshAt}"`)
      expect(markup(refreshed)).toContain('/a/scheduled')
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime('2026-07-29T01:01:00Z')
        const serverMarkup = markup(refreshed)
        vi.setSystemTime('2026-07-29T03:00:00Z')
        const browserMarkup = markup(refreshed)
        expect(serverMarkup.match(/<time[^>]*>.*?<\/time>/)?.[0]).toBe(
          browserMarkup.match(/<time[^>]*>.*?<\/time>/)?.[0],
        )
        expect(serverMarkup).toContain('2026-07-29 01:00:00 UTC</time>')
      } finally {
        vi.useRealTimers()
      }
      await publish(3, false)
      const humanOnly = await loader(loaderArgs())
      expect(humanOnly.projectActivity.pins[0]?.dataUpdatedAt).toBeNull()
      expect(markup(humanOnly)).not.toContain('データ更新')
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime('2026-07-29T02:00:00Z')
        expect(markup(humanOnly)).toContain('<span>2 時間前</span>')
      } finally {
        vi.useRealTimers()
      }
      await publish(4, true)
      const mixed = await loader(loaderArgs())
      expect(mixed.files.map((file) => file.id)).toEqual(['scheduled', 'other'])
      expect(mixed.files[0]).toMatchObject({
        versionCount: 4,
        badgeVersionNumber: 4,
        latestPublishedAt: NOW,
      })
      expect(mixed.projectActivity.pins[0]).toMatchObject({
        latestVersionNumber: 3,
        latestPublishedAt: NOW,
        latestAuthorEmail: 'u1@example.com',
      })
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime('2026-07-29T02:00:00Z')
        expect(markup(mixed)).toContain('<span>2 時間前</span>')
      } finally {
        vi.useRealTimers()
      }
      expect(markup(mixed)).toContain('データ更新')
      expect(markup(mixed)).toContain('<span>v3</span>')
      expect(markup(mixed)).not.toContain('<span>v4</span>')
      await db
        .deleteFrom('versions')
        .where('id', 'in', ['version1', 'version3'])
        .execute()
      const pruned = await loader(loaderArgs())
      expect(pruned.projectActivity.pins).toHaveLength(1)
      expect(pruned.projectActivity.pins[0]).toMatchObject({
        latestVersionNumber: 0,
        latestPublishedAt: null,
        latestAuthorEmail: null,
      })
      expect(markup(pruned)).not.toContain('時間前')
      expect(markup(pruned)).toContain('データ更新')
      expect(markup(pruned)).toContain('/a/scheduled')
    } finally {
      await db.destroy()
    }
  },
)

vi.mock('../_home/+components/topbar', () => ({
  Topbar: ({
    searchProject,
  }: {
    searchProject?: { id: string; name: string }
  }) => (
    <header data-search-project={searchProject?.id}>
      {searchProject?.name}
    </header>
  ),
}))

test('the actual project route supplies its current id and name to header search', async () => {
  const { db } = await fixture()
  try {
    const data = await loader(loaderArgs())
    const html = renderUnderAppShell(<ProjectDetail loaderData={data} />, {
      handle,
      loaderData: data,
    })
    expect(html).toContain('data-search-project="proj1"')
    expect(html).toContain('>Project</header>')
  } finally {
    await db.destroy()
  }
})
