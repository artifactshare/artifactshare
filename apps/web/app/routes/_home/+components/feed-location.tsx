import { HouseIcon, StackIcon } from '@phosphor-icons/react'
import type { FeedEventRow } from '~/services/events.server'
import type { Translator } from '~/lib/i18n'

export function feedLocation(
  row: FeedEventRow,
  showLocation: boolean,
  t: Translator['t'],
) {
  const isDigest = typeof row.viewedFileCount === 'number'
  const isAddDigest =
    row.type === 'artifact_created' && (row.addCount ?? 0) >= 2
  return showLocation &&
    !isDigest &&
    !isAddDigest &&
    (row.isViewerInbox ||
      (row.containerKind === 'project' && row.containerName)) ? (
    row.isViewerInbox ? (
      <>
        <HouseIcon size={13} aria-hidden="true" /> {t('tb.home')}
      </>
    ) : (
      <>
        <StackIcon size={13} aria-hidden="true" /> {row.containerName}
      </>
    )
  ) : null
}
