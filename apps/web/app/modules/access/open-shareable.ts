import type { Kysely, SelectQueryBuilder } from 'kysely'
import type { DB } from '~/types/db'
import {
  facts,
  viewerAccessAllowed,
  type LoadedViewerAccessFacts,
} from './facts'

export type OpenShareableInput = {
  shareableId: string
  viewerUserId: string | null
  now: string
}

export type OpenedShareable<Row> =
  | { kind: 'not-found' }
  | {
      kind: 'open' | 'denied'
      shareable: Row
      facts: LoadedViewerAccessFacts
    }

type ShareableQuery = SelectQueryBuilder<DB, 'shareables', {}>
type RowQuery<Row> = { executeTakeFirst(): Promise<Row | undefined> }

export function openShareable(
  db: Kysely<DB>,
  input: OpenShareableInput,
): Promise<OpenedShareable<{ id: string }>>
export function openShareable<Row>(
  db: Kysely<DB>,
  input: OpenShareableInput,
  select: (shareable: ShareableQuery) => RowQuery<Row>,
): Promise<OpenedShareable<Row>>
export async function openShareable(
  db: Kysely<DB>,
  input: OpenShareableInput,
  select: (shareable: ShareableQuery) => RowQuery<unknown> = (shareable) =>
    shareable.select('shareables.id'),
): Promise<OpenedShareable<unknown>> {
  const [shareable, accessFacts] = await Promise.all([
    select(
      db
        .selectFrom('shareables')
        .where('shareables.id', '=', input.shareableId),
    ).executeTakeFirst(),
    facts(db, input),
  ])
  if (!shareable || !accessFacts) return { kind: 'not-found' }
  return {
    kind: viewerAccessAllowed(accessFacts) ? 'open' : 'denied',
    shareable,
    facts: accessFacts,
  }
}
