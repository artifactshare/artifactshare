import { describe, expect, test } from 'vitest'
import { displayTitle, editableTitle } from './display-title'
import { displayTitleSql } from './display-title-sql.server'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const STORED = [null, '', 'Stored'] as const

describe('displayTitle', () => {
  test('prefers titleOverride', () => {
    expect(
      displayTitle({
        titleOverride: 'Override',
        derivedTitle: 'Derived',
        name: 'File',
      }),
    ).toBe('Override')
  })

  test('falls back to derivedTitle then name', () => {
    expect(
      displayTitle({
        titleOverride: null,
        derivedTitle: 'Derived',
        name: 'File',
      }),
    ).toBe('Derived')
    expect(
      displayTitle({ titleOverride: null, derivedTitle: null, name: 'File' }),
    ).toBe('File')
  })

  test('skips a stored empty string the way it skips a missing one', () => {
    expect(
      displayTitle({
        titleOverride: '',
        derivedTitle: 'Derived',
        name: 'File',
      }),
    ).toBe('Derived')
    expect(
      displayTitle({ titleOverride: '', derivedTitle: '', name: 'File' }),
    ).toBe('File')
    expect(editableTitle({ titleOverride: '', derivedTitle: '' })).toBeNull()
  })
})

test('displayTitleSql picks what displayTitle picks for every stored combination', async () => {
  const { sqlite, db } = createMigratedInMemoryDb()
  const now = '2026-01-01T00:00:00.000Z'
  sqlite.exec(
    `INSERT INTO workspaces (
       id, hd, name, created_at, plan, storage_used_bytes, storage_updated_at,
       link_expiry_default_days, link_expiry_max_days
     ) VALUES ('ws1', 'example.com', 'Example', '${now}', 'free', 0, '${now}', 30, NULL)`,
  )
  sqlite.exec(
    `INSERT INTO users (
       id, email, email_verified, name, image, created_at, updated_at,
       workspace_id, locale
     ) VALUES ('u1', 'u1@example.com', 1, 'User', NULL, '${now}', '${now}',
       'ws1', NULL)`,
  )
  sqlite.exec(
    `INSERT INTO artifact_containers (
       id, workspace_id, kind, owner_user_id, created_by_id, name,
       base_visibility, archived_at, created_at, updated_at
     ) VALUES ('inbox-1', 'ws1', 'inbox', 'u1', 'u1', 'Home', 'private', NULL,
       '${now}', '${now}')`,
  )
  const insert = sqlite.prepare(
    `INSERT INTO shareables (
       id, workspace_id, owner_user_id, name, derived_title, title_override,
       artifact_kind, visibility, container_id, created_at, updated_at
     ) VALUES (?, 'ws1', 'u1', ?, ?, ?, 'markdown_page', 'workspace', 'inbox-1',
       '${now}', '${now}')`,
  )
  const expected = new Map<string, string>()
  for (const titleOverride of STORED) {
    for (const derivedTitle of STORED) {
      const id = `s-${STORED.indexOf(titleOverride)}-${STORED.indexOf(derivedTitle)}`
      insert.run(id, 'File name', derivedTitle, titleOverride)
      expected.set(
        id,
        displayTitle({ titleOverride, derivedTitle, name: 'File name' }),
      )
    }
  }

  const rows = await db
    .selectFrom('shareables')
    .select(['shareables.id', displayTitleSql('shareables').as('title')])
    .execute()

  expect(new Map(rows.map((row) => [row.id, row.title]))).toEqual(expected)
  await db.destroy()
})
