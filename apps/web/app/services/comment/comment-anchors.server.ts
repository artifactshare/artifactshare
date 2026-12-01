import { z } from 'zod'
import type { TextLocus } from '~/lib/csp-reporter'
import { type Kysely, type Compilable, sql } from 'kysely'
import type { DB } from '~/types/db'
import {
  parseCommentLocation,
  isCommentLocationServed,
} from '@artifactshare/viewer-kit/reporter/comment-location'
import { staticSitePathCandidates } from '@artifactshare/viewer-kit/reporter/static-site-paths'
import type { CommentAccess } from './comment-access.server'
import { nowIso } from '~/lib/datetime'
import { runD1Batch } from '~/lib/d1-batch.server'

export const MAX_QUOTED_TEXT_LENGTH = 1000

export const MAX_CONTEXT_TEXT_LENGTH = 400

export interface CommentAnchorInput {
  locus?: TextLocus
  selectorFormat?: 'normalized-v1' | 'quote-v1'
  textHash?: string | null
  ambiguousAtCreation?: boolean
  versionId?: string | null
  quotedText: string
  prefixText: string
  suffixText: string
  textStart: number | null
  textEnd: number | null
  cssPath: string | null
  targetPath?: string
}

export interface PdfPageAnchorInput {
  kind: 'pdf-page'
  pageNumber: number
  versionId: string
}

export type CommentThreadAnchorInput = CommentAnchorInput | PdfPageAnchorInput

export interface QuoteAnchorInput {
  quote: string
  before?: string
  after?: string
}

export type BuildQuoteAnchorResult =
  | { kind: 'ok'; anchor: CommentAnchorInput }
  | { kind: 'unsupported' }
  | { kind: 'invalid' }

export async function isStaticSiteLocationServed(
  db: Kysely<DB>,
  shareableId: string,
  versionId: string | null,
  location: string,
): Promise<boolean> {
  const parsed = parseCommentLocation(location)
  if (!versionId || !parsed) return false
  const { direct, fallback } = staticSitePathCandidates(parsed.pathname)
  const candidates = fallback ? [...direct, fallback] : direct
  const rows = await db
    .selectFrom('versions')
    .leftJoin('version_files', (join) =>
      join
        .onRef('version_files.version_id', '=', 'versions.id')
        .on('version_files.path', 'in', candidates),
    )
    .select(['versions.fallback_to_index', 'version_files.path'])
    .where('versions.id', '=', versionId)
    .where('versions.shareable_id', '=', shareableId)
    .where('versions.artifact_kind', '=', 'static_site')
    .execute()
  const [firstRow] = rows
  if (!firstRow) return false
  const files = new Set(
    rows.flatMap((row) => (row.path === null ? [] : [row.path])),
  )
  return isCommentLocationServed(
    location,
    files,
    Number(firstRow.fallback_to_index) === 1,
  )
}

export function validTextHash(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

export function canUseQuoteAnchors(access: CommentAccess): boolean {
  return (
    (access.artifactKind === 'html_page' ||
      access.artifactKind === 'markdown_page') &&
    Boolean(access.currentVersionId) &&
    Boolean(access.r2Key)
  )
}

export function buildQuoteAnchor(
  access: CommentAccess,
  input: QuoteAnchorInput,
): BuildQuoteAnchorResult {
  if (!canUseQuoteAnchors(access)) return { kind: 'unsupported' }
  if (
    typeof input.quote !== 'string' ||
    (input.before !== undefined && typeof input.before !== 'string') ||
    (input.after !== undefined && typeof input.after !== 'string')
  )
    return { kind: 'invalid' }
  const quote = input.quote.replace(/\s+/g, ' ').trim()
  const before = (input.before ?? '').replace(/\s+/g, ' ')
  const after = (input.after ?? '').replace(/\s+/g, ' ')
  if (
    !quote ||
    quote.length > MAX_QUOTED_TEXT_LENGTH ||
    before.length > MAX_CONTEXT_TEXT_LENGTH ||
    after.length > MAX_CONTEXT_TEXT_LENGTH
  )
    return { kind: 'invalid' }
  return {
    kind: 'ok',
    anchor: {
      quotedText: quote,
      prefixText: before,
      suffixText: after,
      selectorFormat: 'quote-v1',
      textStart: null,
      textEnd: null,
      cssPath: null,
    },
  }
}

export interface AnchorResolutionInput {
  threadId: string
  state: 'attached' | 'needs-check'
  textStart: number | null
  textEnd: number | null
  textHash: string | null
}

export function isAnchorResolution(
  value: unknown,
): value is AnchorResolutionInput {
  if (!value || typeof value !== 'object') return false
  const v = value as AnchorResolutionInput
  if (typeof v.threadId !== 'string' || !v.threadId || v.threadId.length > 128)
    return false
  if (v.state === 'needs-check')
    return v.textStart === null && v.textEnd === null && v.textHash === null
  return (
    v.state === 'attached' &&
    Number.isSafeInteger(v.textStart) &&
    Number.isSafeInteger(v.textEnd) &&
    v.textStart! >= 0 &&
    v.textEnd! > v.textStart! &&
    validTextHash(v.textHash)
  )
}

const AnchorResolutionsPayloadSchema = z.object({
  versionId: z.string(),
  targetPath: z.string().max(1000),
  frameToken: z.string().regex(/^[a-f0-9]{64}$/),
  generation: z.int().nonnegative(),
  results: z
    .array(z.custom<AnchorResolutionInput>(isAnchorResolution))
    .max(100),
})

export type AnchorResolutionsPayload = z.infer<
  typeof AnchorResolutionsPayloadSchema
>

export function parseAnchorResolutionsPayload(
  value: unknown,
): AnchorResolutionsPayload | null {
  const parsed = AnchorResolutionsPayloadSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export async function storeAnchorResolutions(
  db: Kysely<DB>,
  access: CommentAccess,
  input: AnchorResolutionsPayload,
): Promise<boolean> {
  const staticSite = access.artifactKind === 'static_site'
  if (staticSite) {
    if (
      !(await isStaticSiteLocationServed(
        db,
        access.shareableId,
        input.versionId,
        input.targetPath,
      ))
    )
      return false
  } else {
    const version = await db
      .selectFrom('versions')
      .select(['id', 'entrypoint_path'])
      .where('id', '=', input.versionId)
      .where('shareable_id', '=', access.shareableId)
      .executeTakeFirst()
    if (
      !version ||
      (version.entrypoint_path ?? '/index.html') !== input.targetPath
    )
      return false
  }
  const writes: Compilable<unknown>[] = []
  const anchors = input.results.length
    ? await db
        .selectFrom('comment_anchors')
        .innerJoin(
          'comment_threads',
          'comment_threads.id',
          'comment_anchors.thread_id',
        )
        .select([
          'comment_anchors.id',
          'comment_anchors.thread_id',
          'comment_anchors.quoted_text',
          'comment_anchors.selector_format',
          'comment_anchors.target_path',
          'comment_threads.shareable_id',
        ])
        .where(
          'thread_id',
          'in',
          input.results.map((result) => result.threadId),
        )
        .where('comment_anchors.page_number', 'is', null)
        .execute()
    : []
  const anchorsByThread = new Map(
    anchors.map((anchor) => [anchor.thread_id, anchor]),
  )
  for (const anchor of anchors) {
    if (anchor.shareable_id !== access.shareableId) return false
    if (staticSite && anchor.target_path !== input.targetPath) return false
  }
  for (const result of input.results) {
    const anchor = anchorsByThread.get(result.threadId)
    if (!anchor) continue
    if (anchor.shareable_id !== access.shareableId) return false
    const quote =
      anchor.selector_format === 'normalized-v1'
        ? anchor.quoted_text
        : anchor.quoted_text.replace(/\s+/g, ' ').trim()
    if (
      result.state === 'attached' &&
      result.textEnd! - result.textStart! !== quote.length
    )
      continue
    const values = {
      anchor_id: anchor.id,
      version_id: input.versionId,
      target_path: input.targetPath,
      state: result.state,
      hint_start: result.textStart,
      hint_end: result.textEnd,
      text_hash: result.textHash,
      frame_token: input.frameToken,
      generation: input.generation,
      updated_at: nowIso(),
    }
    writes.push(
      db
        .insertInto('comment_anchor_results')
        .values(values)
        .onConflict((oc) =>
          oc
            .columns(['anchor_id', 'version_id', 'target_path'])
            .doUpdateSet(
              result.state === 'attached'
                ? values
                : {
                    ...values,
                    hint_start: sql`comment_anchor_results.hint_start`,
                    hint_end: sql`comment_anchor_results.hint_end`,
                    text_hash: sql`comment_anchor_results.text_hash`,
                  },
            )
            .where((eb) =>
              eb.or([
                eb.and([
                  eb(
                    'comment_anchor_results.frame_token',
                    '=',
                    input.frameToken,
                  ),
                  eb(
                    'comment_anchor_results.generation',
                    '<',
                    input.generation,
                  ),
                ]),
                eb.and([
                  eb(
                    'comment_anchor_results.frame_token',
                    '!=',
                    input.frameToken,
                  ),
                  ...(result.state === 'attached'
                    ? []
                    : [eb('comment_anchor_results.state', '!=', 'attached')]),
                ]),
              ]),
            ),
        ),
    )
  }
  if (writes.length) await runD1Batch(db, ...writes)
  return true
}
