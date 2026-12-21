import { MAX_PDF_PAGE_COUNT } from './pdf-page-limits.js'

import { REPORTER_MESSAGE_SOURCE } from './reporter-constants.js'

export {
  PARENT_MESSAGE_SOURCE,
  REPORTER_MESSAGE_SOURCE,
} from './reporter-constants.js'

export interface Rect {
  top: number
  left: number
  width: number
  height: number
}

export interface TextLocus {
  headings: string[]
  block_text: string
}

type Message<K extends string, F = unknown> = {
  source: typeof REPORTER_MESSAGE_SOURCE
  kind: K
} & F

export type ReadyMessage = Message<
  'ready',
  { challenge?: string; token?: string; editing?: true }
>

export type HashChangedMessage = Message<
  'hash-changed',
  { hash: string; path: string; token: string }
>

export type CspViolationMessage = Message<
  'csp-violation',
  {
    directive: string
    blockedURI: string
    sourceFile: string | null
    lineNumber: number | null
    sample?: string
    disposition?: 'enforce' | 'report'
  }
>

export type CspViolationBody = Omit<CspViolationMessage, 'source'>

export type TextSelectionMessage = Message<
  'text-selection',
  {
    /** invariant: a malformed locus drops the locus, not the selection (test: apps/web/app/lib/csp-reporter.test.ts) */
    locus?: unknown
    targetPath?: string | null | undefined
    token: string
    quotedText: string
    prefixText: string
    suffixText: string
    textStart: number
    textEnd: number
    selectorFormat: 'normalized-v1'
    textHash: string
    ambiguousAtCreation: boolean
    versionId: string | null
    cssPath: string | null
    rect: Rect
  }
>

export type TextSelectionClearedMessage = Message<'text-selection-cleared'>

export interface AnchorResolution {
  threadId: string
  state: 'attached' | 'needs-check' | 'checking'
  textStart: number | null
  textEnd: number | null
  textHash: string | null
}

export type AnchorResolutionMessage = Message<
  'anchor-resolutions',
  {
    token: string
    versionId: string | null
    targetPath: string | null
    generation: number
    results: AnchorResolution[]
  }
>

export interface AnchorVerdict {
  thread: string
  attached: boolean
  position_state: 'attached' | 'checking' | 'needs-check' | 'other-screen'
}

export type AnchorVerdictsMessage = Message<
  'anchor-verdicts',
  { verificationId: number; generation: number; verdicts: AnchorVerdict[] }
>

export type CommentThreadSelectedMessage = Message<
  'comment-thread-selected',
  { threadId: string; rect: Rect }
>

export type CommentOutsidePointerDownMessage =
  Message<'comment-outside-pointer-down'>

export type LinkClickedMessage = Message<
  'link-clicked',
  { href: string; token?: string }
>

export type MermaidRenderRequestMessage = Message<
  'mermaid-render-request',
  { renderToken: string; diagrams: Array<{ id: string; source: string }> }
>

export type ElementAnnotateMessage = Message<
  'element-annotate',
  {
    selector: string
    label: string
    contextText: string
    tagName: string
    editable?: boolean
    rect: Rect
  } & (
    | { ownText: string; ownTextHash?: never; ownTextExcerpt?: never }
    | { ownTextHash: string; ownTextExcerpt: string; ownText?: never }
  )
>

export type AnnotationGeometryMessage = Message<
  'annotation-geometry',
  { pickSequence: number; rect: Rect | null }
>

export type EditTextMessage = Message<
  'edit-text',
  { pickSequence: number; text: string }
>

export type EditEndedMessage = Message<'edit-ended', { pickSequence: number }>

export type EditKeyMessage = Message<
  'edit-key',
  { pickSequence: number; key: 'commit' | 'cancel' | 'comment' }
>

export type ScreenMessage = Message<'screen', { screen: string }>

export type ScreenShownMessage = Message<
  'screen-shown',
  { screen: string; outcome: 'shown' | 'not-shown' | 'superseded' }
>

export type PdfPageChangedMessage =
  | Message<
      'pdf-page-changed',
      { token: string; state: 'ready'; pageNumber: number; pageCount: number }
    >
  | Message<'pdf-page-changed', { token: string; state: 'unavailable' }>

export type MediaPermissionRequestMessage = Message<'media-permission-request'>

export type ReporterMessage =
  | ReadyMessage
  | HashChangedMessage
  | CspViolationMessage
  | TextSelectionMessage
  | TextSelectionClearedMessage
  | AnchorResolutionMessage
  | AnchorVerdictsMessage
  | CommentThreadSelectedMessage
  | CommentOutsidePointerDownMessage
  | LinkClickedMessage
  | MermaidRenderRequestMessage
  | ElementAnnotateMessage
  | AnnotationGeometryMessage
  | EditTextMessage
  | EditEndedMessage
  | EditKeyMessage
  | ScreenMessage
  | ScreenShownMessage
  | PdfPageChangedMessage
  | MediaPermissionRequestMessage

export type ReporterMessageBody = ReporterMessage extends infer M
  ? M extends ReporterMessage
    ? Omit<M, 'source'>
    : never
  : never

export type SandboxMessage = Extract<
  ReporterMessage,
  { kind: (typeof SANDBOX_MESSAGE_KINDS)[number] }
>

export type PreviewObservation = Extract<
  ReporterMessage,
  { kind: (typeof PREVIEW_MESSAGE_KINDS)[number] }
> & {
  previewCapability: string
  documentGeneration: number
  sequence: number
}

export const SANDBOX_MESSAGE_KINDS = [
  'pdf-page-changed',
  'hash-changed',
  'csp-violation',
  'ready',
  'text-selection',
  'anchor-resolutions',
  'text-selection-cleared',
  'comment-thread-selected',
  'comment-outside-pointer-down',
  'link-clicked',
  'mermaid-render-request',
  'media-permission-request',
] as const

export const PREVIEW_MESSAGE_KINDS = [
  'ready',
  'screen',
  'screen-shown',
  'annotation-geometry',
  'element-annotate',
  'edit-text',
  'edit-ended',
  'edit-key',
  'text-selection',
  'anchor-verdicts',
] as const

const TEXT_SELECTION_LIMITS = {
  viewer: { quotedText: 1000, contextText: 400 },
  preview: { quotedText: 16_384, contextText: 4096 },
} as const

type Context = keyof typeof TEXT_SELECTION_LIMITS
type Fields = Record<string, unknown>

function isRecord(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasKeys(
  value: Fields,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value)
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  )
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max
}

function isHex64(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function isCount(value: unknown, max = Number.MAX_SAFE_INTEGER): boolean {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= max
  )
}

function isPositiveCount(value: unknown): boolean {
  return isCount(value) && (value as number) > 0
}

const RECT_KEYS = ['top', 'left', 'width', 'height'] as const

export function isRect(value: unknown): value is Rect {
  return (
    isRecord(value) &&
    hasKeys(value, RECT_KEYS) &&
    RECT_KEYS.every((key) => {
      const coordinate = value[key]
      return (
        typeof coordinate === 'number' &&
        Number.isFinite(coordinate) &&
        Math.abs(coordinate) <= 1_000_000 &&
        ((key !== 'width' && key !== 'height') || coordinate >= 0)
      )
    })
  )
}

export function parseTextLocus(value: unknown): TextLocus | undefined {
  if (!isRecord(value)) return undefined
  const { headings, block_text } = value
  if (
    !Array.isArray(headings) ||
    headings.length > 6 ||
    typeof block_text !== 'string' ||
    block_text.length > 600
  )
    return undefined
  for (let index = 0; index < headings.length; index++) {
    if (!Object.hasOwn(headings, index) || !isText(headings[index], 120))
      return undefined
  }
  return { headings: [...(headings as string[])], block_text }
}

function isAnchorResolution(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasKeys(value, ['threadId', 'state', 'textStart', 'textEnd', 'textHash'])
  )
    return false
  if (typeof value.threadId !== 'string' || value.threadId.length > 128)
    return false
  if (value.state === 'checking' || value.state === 'needs-check')
    return (
      value.textStart === null &&
      value.textEnd === null &&
      value.textHash === null
    )
  return (
    value.state === 'attached' &&
    isCount(value.textStart) &&
    isCount(value.textEnd) &&
    (value.textEnd as number) > (value.textStart as number) &&
    isHex64(value.textHash)
  )
}

function isAnchorVerdict(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasKeys(value, ['thread', 'attached', 'position_state']) &&
    isText(value.thread, 128) &&
    typeof value.attached === 'boolean' &&
    (value.attached
      ? value.position_state === 'attached'
      : value.position_state === 'checking' ||
        value.position_state === 'needs-check' ||
        value.position_state === 'other-screen')
  )
}

function isMermaidDiagram(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasKeys(value, ['id', 'source']) &&
    typeof value.id === 'string' &&
    /^artifactshare-mermaid-\d+$/.test(value.id) &&
    typeof value.source === 'string' &&
    value.source.length > 0 &&
    value.source.length <= 20_000
  )
}

function validFields(kind: unknown, v: Fields, context: Context): boolean {
  switch (kind) {
    case 'ready':
      if (hasKeys(v, [])) return true
      return (
        hasKeys(v, ['challenge', 'token'], ['editing']) &&
        isText(v.challenge, 64) &&
        isHex64(v.token) &&
        (!Object.hasOwn(v, 'editing') || v.editing === true)
      )
    case 'hash-changed':
      return (
        hasKeys(v, ['hash', 'path', 'token']) &&
        isHex64(v.token) &&
        isText(v.path, 8192) &&
        isText(v.hash, 2048) &&
        (v.hash === '' || v.hash[0] === '#')
      )
    case 'csp-violation':
      return (
        hasKeys(
          v,
          ['directive', 'blockedURI', 'sourceFile', 'lineNumber'],
          ['sample', 'disposition'],
        ) &&
        typeof v.directive === 'string' &&
        typeof v.blockedURI === 'string' &&
        (v.sourceFile === null || typeof v.sourceFile === 'string') &&
        (v.lineNumber === null ||
          (typeof v.lineNumber === 'number' &&
            Number.isFinite(v.lineNumber) &&
            v.lineNumber >= 0)) &&
        (!Object.hasOwn(v, 'sample') || isText(v.sample, 80)) &&
        (!Object.hasOwn(v, 'disposition') ||
          v.disposition === 'enforce' ||
          v.disposition === 'report')
      )
    case 'text-selection': {
      const limits = TEXT_SELECTION_LIMITS[context]
      return (
        hasKeys(
          v,
          [
            'token',
            'quotedText',
            'prefixText',
            'suffixText',
            'textStart',
            'textEnd',
            'selectorFormat',
            'textHash',
            'ambiguousAtCreation',
            'versionId',
            'cssPath',
            'rect',
          ],
          ['locus', 'targetPath'],
        ) &&
        isHex64(v.token) &&
        isText(v.quotedText, limits.quotedText) &&
        v.quotedText.length > 0 &&
        isText(v.prefixText, limits.contextText) &&
        isText(v.suffixText, limits.contextText) &&
        isCount(v.textStart, 100_000_000) &&
        isCount(v.textEnd, 100_000_000) &&
        (v.textEnd as number) - (v.textStart as number) ===
          v.quotedText.length &&
        v.selectorFormat === 'normalized-v1' &&
        isHex64(v.textHash) &&
        typeof v.ambiguousAtCreation === 'boolean' &&
        (v.versionId === null || isText(v.versionId, 128)) &&
        (v.cssPath === null || isText(v.cssPath, 4096)) &&
        (v.targetPath === undefined ||
          v.targetPath === null ||
          isText(v.targetPath, 1000)) &&
        isRect(v.rect)
      )
    }
    case 'text-selection-cleared':
    case 'comment-outside-pointer-down':
    case 'media-permission-request':
      return hasKeys(v, [])
    case 'anchor-resolutions':
      return (
        hasKeys(v, [
          'token',
          'versionId',
          'targetPath',
          'generation',
          'results',
        ]) &&
        isHex64(v.token) &&
        (v.versionId === null || typeof v.versionId === 'string') &&
        (v.targetPath === null || typeof v.targetPath === 'string') &&
        isCount(v.generation) &&
        Array.isArray(v.results) &&
        v.results.length <= 100 &&
        v.results.every(isAnchorResolution)
      )
    case 'anchor-verdicts':
      return (
        hasKeys(v, ['verificationId', 'generation', 'verdicts']) &&
        isCount(v.verificationId) &&
        isCount(v.generation) &&
        Array.isArray(v.verdicts) &&
        v.verdicts.length <= 1000 &&
        v.verdicts.every(isAnchorVerdict) &&
        new Set(v.verdicts.map((verdict: Fields) => verdict.thread)).size ===
          v.verdicts.length
      )
    case 'comment-thread-selected':
      return (
        hasKeys(v, ['threadId', 'rect']) &&
        isText(v.threadId, 128) &&
        isRect(v.rect)
      )
    case 'link-clicked':
      return (
        hasKeys(v, ['href'], ['token']) &&
        typeof v.href === 'string' &&
        (!Object.hasOwn(v, 'token') || typeof v.token === 'string')
      )
    case 'mermaid-render-request':
      return (
        hasKeys(v, ['renderToken', 'diagrams']) &&
        typeof v.renderToken === 'string' &&
        v.renderToken.length > 0 &&
        v.renderToken.length <= 128 &&
        Array.isArray(v.diagrams) &&
        v.diagrams.length > 0 &&
        v.diagrams.length <= 16 &&
        v.diagrams.every(isMermaidDiagram)
      )
    case 'element-annotate': {
      const hashed = Object.hasOwn(v, 'ownTextHash')
      return (
        hasKeys(
          v,
          [
            'selector',
            'label',
            'contextText',
            'tagName',
            'rect',
            ...(hashed ? ['ownTextHash', 'ownTextExcerpt'] : ['ownText']),
          ],
          ['editable'],
        ) &&
        isText(v.selector, 4096) &&
        isText(v.label, 1024) &&
        isText(v.contextText, 4096) &&
        (hashed
          ? isHex64(v.ownTextHash) && isText(v.ownTextExcerpt, 16_000)
          : isText(v.ownText, 1_000_000)) &&
        isText(v.tagName, 128) &&
        (!Object.hasOwn(v, 'editable') || typeof v.editable === 'boolean') &&
        isRect(v.rect)
      )
    }
    case 'annotation-geometry':
      return (
        hasKeys(v, ['pickSequence', 'rect']) &&
        isPositiveCount(v.pickSequence) &&
        (v.rect === null || isRect(v.rect))
      )
    case 'edit-text':
      return (
        hasKeys(v, ['pickSequence', 'text']) &&
        isPositiveCount(v.pickSequence) &&
        isText(v.text, 16_000)
      )
    case 'edit-ended':
      return hasKeys(v, ['pickSequence']) && isPositiveCount(v.pickSequence)
    case 'edit-key':
      return (
        hasKeys(v, ['pickSequence', 'key']) &&
        isPositiveCount(v.pickSequence) &&
        (v.key === 'commit' || v.key === 'cancel' || v.key === 'comment')
      )
    case 'screen':
      return hasKeys(v, ['screen']) && isText(v.screen, 1000)
    case 'screen-shown':
      return (
        hasKeys(v, ['screen', 'outcome']) &&
        isText(v.screen, 1000) &&
        (v.outcome === 'shown' ||
          v.outcome === 'not-shown' ||
          v.outcome === 'superseded')
      )
    case 'pdf-page-changed':
      if (!isHex64(v.token)) return false
      if (v.state === 'unavailable') return hasKeys(v, ['token', 'state'])
      return (
        v.state === 'ready' &&
        hasKeys(v, ['token', 'state', 'pageNumber', 'pageCount']) &&
        isCount(v.pageCount, MAX_PDF_PAGE_COUNT) &&
        isPositiveCount(v.pageNumber) &&
        (v.pageNumber as number) <= (v.pageCount as number)
      )
    default:
      return false
  }
}

function withoutKeys(value: Fields, names: readonly string[]): Fields {
  const rest: Fields = {}
  for (const key of Object.keys(value))
    if (!names.includes(key)) rest[key] = value[key]
  return rest
}

export function parseSandboxMessage(value: unknown): SandboxMessage | null {
  if (!isRecord(value) || value.source !== REPORTER_MESSAGE_SOURCE) return null
  if (!(SANDBOX_MESSAGE_KINDS as readonly unknown[]).includes(value.kind))
    return null
  return validFields(
    value.kind,
    withoutKeys(value, ['source', 'kind']),
    'viewer',
  )
    ? (value as SandboxMessage)
    : null
}

const PREVIEW_ENVELOPE = [
  'source',
  'kind',
  'previewCapability',
  'documentGeneration',
  'sequence',
] as const

export function parsePreviewObservation(
  value: unknown,
): PreviewObservation | null {
  if (
    !isRecord(value) ||
    value.source !== REPORTER_MESSAGE_SOURCE ||
    !isHex64(value.previewCapability) ||
    !isCount(value.documentGeneration) ||
    !isPositiveCount(value.sequence) ||
    !(PREVIEW_MESSAGE_KINDS as readonly unknown[]).includes(value.kind)
  )
    return null
  const fields = withoutKeys(value, PREVIEW_ENVELOPE)
  if (value.kind === 'ready' && !Object.hasOwn(fields, 'token')) return null
  if (value.kind === 'text-selection' && fields.versionId !== null) return null
  return validFields(value.kind, fields, 'preview')
    ? (value as PreviewObservation)
    : null
}
