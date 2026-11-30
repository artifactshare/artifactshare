import type { FileRowData } from '~/lib/file-row-data'

export type RestrictedRecentRow = {
  kind: 'restricted'
  shareableId: string
  title: string
  ownerName: string | null
  ownerImage: string | null
  lastViewedAt: string | null
}

export type RecentRow =
  | { kind: 'file'; file: FileRowData }
  | RestrictedRecentRow
