import type { Kysely } from 'kysely'
import { env } from 'cloudflare:workers'
import { nowIso } from '~/lib/datetime'
import type { DB } from '~/types/db'
import { createShareableId } from '~/lib/shareable-id'

const MAX_SHAREABLE_ID_ATTEMPTS = 5

type ArtifactLiveBinding = {
  getByName(name: string): {
    notifyVersionChanged(currentVersionId: string): Promise<void> | void
  }
}

export async function notifyArtifactVersionChanged(
  shareableId: string,
  currentVersionId: string,
  live: ArtifactLiveBinding | undefined = (
    env as { ARTIFACT_LIVE?: ArtifactLiveBinding }
  ).ARTIFACT_LIVE,
): Promise<void> {
  if (!live) return
  try {
    await live.getByName(shareableId).notifyVersionChanged(currentVersionId)
  } catch (err) {
    console.error('artifact_version_live_notify_failed', {
      shareable_id: shareableId,
      current_version_id: currentVersionId,
      err,
    })
  }
}

export function batchMutationCount(result: unknown): number {
  const value = Array.isArray(result) ? result[0] : result
  if (!value || typeof value !== 'object') return 0
  if ('numInsertedOrUpdatedRows' in value) {
    return Number(value.numInsertedOrUpdatedRows ?? 0)
  }
  if ('numUpdatedRows' in value) {
    return Number(value.numUpdatedRows ?? 0)
  }
  if ('meta' in value) {
    const meta = value.meta
    if (meta && typeof meta === 'object' && 'changes' in meta) {
      return Number(meta.changes ?? 0)
    }
  }
  return 0
}

export type GenerateShareableIdResult =
  | { kind: 'ok'; id: string }
  | { kind: 'id-exhausted' }

export async function generateUniqueShareableId(
  db: Kysely<DB>,
  now: string = nowIso(),
): Promise<GenerateShareableIdResult> {
  const windowStart = new Date(
    Date.parse(now) - 24 * 60 * 60 * 1000,
  ).toISOString()
  for (let attempt = 0; attempt < MAX_SHAREABLE_ID_ATTEMPTS; attempt++) {
    const candidate = createShareableId()
    const [existing, activePublication] = await Promise.all([
      db
        .selectFrom('shareables')
        .select('id')
        .where('id', '=', candidate)
        .executeTakeFirst(),
      db
        .selectFrom('link_publications')
        .select('shareable_id')
        .where('shareable_id', '=', candidate)
        .where('latest_published_at', '>', windowStart)
        .executeTakeFirst(),
    ])
    if (!existing && !activePublication) return { kind: 'ok', id: candidate }
  }

  return { kind: 'id-exhausted' }
}
