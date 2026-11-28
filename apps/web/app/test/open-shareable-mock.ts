import type {
  LoadedViewerAccessFacts,
  OpenedShareable,
  OpenShareableInput,
} from '~/modules/access'

type QueryChain = {
  where(column: string, operator: string, value: unknown): unknown
}
type MockDb = { selectFrom(table: string): unknown }
type Select = (query: never) => { executeTakeFirst(): Promise<unknown> }

export function openShareableFrom(
  loadFacts: (
    db: never,
    input: OpenShareableInput,
  ) => Promise<LoadedViewerAccessFacts | null | undefined>,
  allowed: (facts: LoadedViewerAccessFacts) => boolean,
) {
  return async (
    db: MockDb,
    input: OpenShareableInput,
    select?: Select,
  ): Promise<OpenedShareable<unknown>> => {
    const query = (db.selectFrom('shareables') as QueryChain).where(
      'shareables.id',
      '=',
      input.shareableId,
    ) as { select(column: string): { executeTakeFirst(): Promise<unknown> } }
    const [shareable, facts] = await Promise.all([
      (select
        ? select(query as never)
        : query.select('shareables.id')
      ).executeTakeFirst(),
      loadFacts(db as never, input),
    ])
    if (!shareable || !facts) return { kind: 'not-found' }
    return { kind: allowed(facts) ? 'open' : 'denied', shareable, facts }
  }
}
