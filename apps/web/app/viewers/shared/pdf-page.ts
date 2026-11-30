import {
  PARENT_MESSAGE_SOURCE,
  REPORTER_MESSAGE_SOURCE,
} from '@artifactshare/viewer-kit/reporter-constants'
import { MAX_PDF_PAGE_COUNT } from '@artifactshare/viewer-kit/pdf-page-limits'

const REPORT_KIND = 'pdf-page-changed'
const COMMAND_KIND = 'pdf-open-page'
const SYNC_KIND = 'pdf-page-sync'

function isPage(value: unknown, max = MAX_PDF_PAGE_COUNT): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= max
  )
}

function isToken(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

export function pdfPageReport(
  snapshot: {
    state: string
    ready: boolean
    page: number
    pageCount: number
  },
  token: string,
) {
  if (
    snapshot.state === 'ready' &&
    snapshot.ready &&
    isPage(snapshot.pageCount) &&
    isPage(snapshot.page, snapshot.pageCount)
  )
    return {
      source: REPORTER_MESSAGE_SOURCE,
      kind: REPORT_KIND,
      token,
      state: 'ready',
      pageNumber: snapshot.page,
      pageCount: snapshot.pageCount,
    } as const
  return {
    source: REPORTER_MESSAGE_SOURCE,
    kind: REPORT_KIND,
    token,
    state: 'unavailable',
  } as const
}

export function pdfPageSyncMessage(token: string) {
  return { source: PARENT_MESSAGE_SOURCE, kind: SYNC_KIND, token } as const
}

export function parsePdfPageSyncMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const message = data as Record<string, unknown>
  if (message.source !== PARENT_MESSAGE_SOURCE || message.kind !== SYNC_KIND)
    return null
  if (Object.keys(message).length !== 3 || !isToken(message.token)) return null
  return message.token
}

export function pdfOpenPageMessage(pageNumber: number) {
  return {
    source: PARENT_MESSAGE_SOURCE,
    kind: COMMAND_KIND,
    pageNumber,
  } as const
}

export function parsePdfOpenPageMessage(data: unknown): number | null {
  if (!data || typeof data !== 'object') return null
  const message = data as Record<string, unknown>
  if (message.source !== PARENT_MESSAGE_SOURCE || message.kind !== COMMAND_KIND)
    return null
  if (Object.keys(message).length !== 3 || !isPage(message.pageNumber))
    return null
  return message.pageNumber
}
