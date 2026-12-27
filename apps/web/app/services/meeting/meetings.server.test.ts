import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { r2OnMemory } from '~/test/r2-on-memory'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const env = vi.hoisted(() => ({
  DEV_FLAGS: 'meetings',
  BUCKET: null as unknown as R2Bucket,
}))
vi.mock('cloudflare:workers', () => ({ env }))
import { loadRecordedMeeting } from './meetings.server'

const ID = 'abc123def4'
const KEY = `meetings/${ID}/a.json`
const recorder = { id: 'u1', workspaceId: 'ws1' }
const colleague = { id: 'u2', workspaceId: 'ws1' }
let fixture: ReturnType<typeof createMigratedInMemoryDb>

beforeEach(async () => {
  env.DEV_FLAGS = 'meetings'
  env.BUCKET = r2OnMemory()
  await env.BUCKET.put(
    KEY,
    JSON.stringify({
      transcript: [{ start: 0, speaker: 'Me', text: 'Hello' }],
      notes: 'Next: Tuesday',
      app_data: { version: 1 },
    }),
  )
  fixture = createMigratedInMemoryDb()
  fixture.sqlite.exec(`
    INSERT INTO workspaces (id, name, created_at) VALUES ('ws1', 'Workspace', '2026-09-01');
    INSERT INTO users (id, email, name, created_at, updated_at, workspace_id) VALUES
      ('u1', 'recorder@example.com', 'Recorder', '2026-09-01', '2026-09-01', 'ws1'),
      ('u2', 'colleague@example.com', 'Colleague', '2026-09-01', '2026-09-01', 'ws1');
    INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
      VALUES ('c1', 'ws1', 'inbox', 'u1', 'u1', 'Home', '2026-09-01', '2026-09-01');
    INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id)
      VALUES ('${ID}', 'ws1', 'u1', 'minutes.md', 'markdown_page', 'workspace', '2026-09-01', '2026-09-01', 'c1');
    INSERT INTO meetings (shareable_id, recorder_user_id, started_at, seconds, r2_key, updated_at)
      VALUES ('${ID}', 'u1', '2026-09-01T01:00:00.000Z', 60, '${KEY}', '2026-09-01');
  `)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fixture.db.destroy()
})

test('the recorder reads the transcript, and a colleague who can open the file does not', async () => {
  expect(await loadRecordedMeeting(fixture.db, recorder, ID)).toEqual({
    transcript: [{ start: 0, speaker: 'Me', text: 'Hello' }],
    notes: 'Next: Tuesday',
  })
  expect(await loadRecordedMeeting(fixture.db, colleague, ID)).toBeNull()
})

test('nobody reads it after the file passes to a colleague', async () => {
  fixture.sqlite.exec("UPDATE shareables SET owner_user_id = 'u2'")
  expect(await loadRecordedMeeting(fixture.db, recorder, ID)).toBeNull()
  expect(await loadRecordedMeeting(fixture.db, colleague, ID)).toBeNull()
})

test('nobody reads it in a workspace without the feature', async () => {
  env.DEV_FLAGS = ''
  expect(await loadRecordedMeeting(fixture.db, recorder, ID)).toBeNull()
})

test('the page opens without the transcript when its text is missing', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await env.BUCKET.delete(KEY)
  expect(await loadRecordedMeeting(fixture.db, recorder, ID)).toBeNull()
})
