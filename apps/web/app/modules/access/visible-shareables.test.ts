import { expect, test } from 'vitest'
import {
  describeCase,
  NOW,
  seedAccessMatrix,
} from '~/test/access-matrix-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { projectAccessAllowedSql } from './facts'
import { projectInReachSql, visibleShareables } from './visible-shareables'

test('a viewer workspace and what they hold outside it add up to everything they can list, once each', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  const viewers = seedAccessMatrix(sqlite, {
    artifactsInContainerWorkspace: true,
  })

  let listedOutside = 0
  const mismatches: string[] = []
  for (const { id } of viewers) {
    const user = await db
      .selectFrom('users')
      .select('workspace_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    const reach = { viewerUserId: id, workspaceId: user.workspace_id }
    const [everywhere, workspace, outside] = await Promise.all(
      (
        [
          { kind: 'everywhere', viewerUserId: id },
          { kind: 'workspace', ...reach },
          { kind: 'outsideWorkspace', ...reach },
        ] as const
      ).map(async (scope) =>
        (
          await visibleShareables(db, scope, NOW)
            .select('shareables.id')
            .where('shareables.id', '>', `${id}/`)
            .where('shareables.id', '<', `${id}0`)
            .execute()
        ).map((row) => row.id),
      ),
    )
    listedOutside += outside!.length
    const parts = [...workspace!, ...outside!]
    const listed = new Set(everywhere)
    const split = new Set(parts)
    expect(split.size).toBe(parts.length)
    for (const missing of everywhere!.filter((file) => !split.has(file)))
      mismatches.push(`viewer ${id} loses ${describeCase(missing)}`)
    for (const extra of parts.filter((file) => !listed.has(file)))
      mismatches.push(`viewer ${id} gains ${describeCase(extra)}`)
  }

  expect(mismatches.slice(0, 20)).toEqual([])
  expect(listedOutside).toBeGreaterThan(0)
  await db.destroy()
}, 60_000)

test('every project a viewer may open is one the project lists start from', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  const viewers = seedAccessMatrix(sqlite)
  let elsewhere = 0
  for (const { id } of viewers) {
    const open = await db
      .selectFrom('artifact_containers as c')
      .innerJoin('users as viewer', (join) => join.on('viewer.id', '=', id))
      .select([
        'c.id',
        'c.workspace_id',
        'viewer.workspace_id as home',
        projectInReachSql('c', id).as('inReach'),
      ])
      .where(projectAccessAllowedSql('c', 'viewer'))
      .execute()
    expect(open.filter((project) => !project.inReach)).toEqual([])
    elsewhere += open.filter((c) => c.workspace_id !== c.home).length
  }
  expect(elsewhere).toBeGreaterThan(0)
  await db.destroy()
}, 60_000)
