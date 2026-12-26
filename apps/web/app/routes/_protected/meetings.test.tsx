import type { DatabaseSync } from 'node:sqlite'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const flags = vi.hoisted(() => ({ on: 'meetings' }))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      DB: createD1MockFromSqliteRef(sqliteRef),
      get DEV_FLAGS() {
        return flags.on
      },
    },
  }
})
import type { Route } from './+types/meetings'
import MeetingsPage, { loader } from './meetings'

let sqlite: DatabaseSync

beforeEach(() => {
  flags.on = 'meetings'
  sqlite = createMigratedInMemoryDb().sqlite
  sqliteRef.current = sqlite
  sqlite.exec(`
    INSERT INTO workspaces (id, name, created_at) VALUES ('ws1', 'Workspace', '2026-09-01');
    INSERT INTO users (id, email, name, created_at, updated_at, workspace_id) VALUES
      ('u1', 'recorder@example.com', 'Recorder', '2026-09-01', '2026-09-01', 'ws1'),
      ('u2', 'colleague@example.com', 'Colleague', '2026-09-01', '2026-09-01', 'ws1');
    INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
      VALUES ('c1', 'ws1', 'inbox', 'u1', 'u1', 'Home', '2026-09-01', '2026-09-01');
  `)
})
afterEach(() => {
  sqlite.close()
  sqliteRef.current = null
})

function addMeeting(
  id: string,
  startedAt: string,
  { owner = 'u1', recorder = 'u1', seconds = 1800 } = {},
) {
  sqlite.exec(`
    INSERT INTO shareables (id, workspace_id, owner_user_id, name, derived_title, artifact_kind, visibility, created_at, updated_at, container_id)
      VALUES ('${id}', 'ws1', '${owner}', 'minutes.md', 'Title ${id}', 'markdown_page', 'private', '2026-09-01', '2026-09-01', 'c1');
    INSERT INTO meetings (shareable_id, recorder_user_id, started_at, seconds, transcript, notes, updated_at)
      VALUES ('${id}', '${recorder}', '${startedAt}', ${seconds}, '[]', '', '2026-09-01');
  `)
}

function load(search = '') {
  return loader({
    context: routeContext({ user: sessionUser() }),
    url: new URL(`https://example.com/meetings${search}`),
  } as never)
}

async function render(search = '') {
  const loaderData = await load(search)
  const router = createMemoryRouter(
    [
      {
        path: '/meetings',
        element: <MeetingsPage {...({ loaderData } as Route.ComponentProps)} />,
      },
    ],
    { initialEntries: ['/meetings'] },
  )
  return renderToStaticMarkup(<RouterProvider router={router} />)
}

test('lists the meetings this person recorded and still owns, newest first', async () => {
  addMeeting('older', '2026-12-01T01:00:00.000Z')
  addMeeting('newer', '2026-12-02T01:00:00.000Z')
  addMeeting('handed-over', '2026-12-03T01:00:00.000Z', { owner: 'u2' })
  addMeeting('of-colleague', '2026-12-03T01:00:00.000Z', { recorder: 'u2' })
  const { meetings } = await load()
  expect(meetings.map((meeting) => meeting.title)).toEqual([
    'Title newer',
    'Title older',
  ])
  const html = await render()
  expect(html).toContain('href="/a/newer"')
  expect(html).toContain('30 min')
  expect(html).toContain('Only me')
})

test('splits a long list into pages', async () => {
  for (let index = 0; index < 31; index++)
    addMeeting(
      `m${index}`,
      new Date(Date.UTC(2026, 10, 1) + index * 3_600_000).toISOString(),
    )
  expect(await load()).toMatchObject({ page: 1, hasOlder: true })
  expect(await render()).toContain('href="/meetings?page=2"')
  const last = await load('?page=2')
  expect(last.meetings.map((meeting) => meeting.id)).toEqual(['m0'])
  expect(last.hasOlder).toBe(false)
  await expect(load('?page=9')).rejects.toMatchObject({ status: 302 })
})

test('opens the recorder, also before the first meeting', async () => {
  const html = await render()
  expect(html).toContain('href="artifact-share://record"')
  expect(html).toContain('No meetings yet')
})

test('is not found where meetings are off', async () => {
  flags.on = ''
  await expect(load()).rejects.toMatchObject({ status: 404 })
})
