import { Link } from 'react-router'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import { withLang } from '~/lib/connect-link'
import type { UserInfo } from '~/lib/user'
import { BrokenFileIcon } from './broken-file-icon'
import { ViewerErrorShell } from './viewer-error-shell'

type UnavailableReason =
  | 'missing'
  | 'too-large'
  | 'open-error'
  | 'copy-forbidden'
  | 'quota-exceeded'
  | 'storage-failed'
  | 'unsupported-mime'
  | 'not-registered'
  | 'link-suspended'

interface UnavailableProps {
  user: UserInfo | null
  reason: UnavailableReason
  screenCaptureError?: string
  appOrigin?: string
}

const MESSAGES = {
  missing: { title: 'unavailable.title', body: 'unavailable.body' },
  'too-large': { title: 'tooLarge.title', body: 'tooLarge.body' },
  'open-error': { title: 'openErr.title', body: 'openErr.body' },
  'copy-forbidden': {
    title: 'storageOpen.title',
    body: 'upload.error.copyForbidden',
  },
  'quota-exceeded': {
    title: 'storageOpen.title',
    body: 'upload.error.quotaExceeded',
  },
  'storage-failed': {
    title: 'storageOpen.title',
    body: 'upload.error.storageFailed',
  },
  'unsupported-mime': { title: 'unsupported.title', body: 'unsupported.body' },
  'not-registered': {
    title: 'storageOpen.title',
    body: 'storageOpen.notRegistered',
  },
  'link-suspended': {
    title: 'linkSuspended.title',
    body: 'linkSuspended.body',
  },
} as const

export function Unavailable({
  user,
  reason,
  screenCaptureError,
  appOrigin,
}: UnavailableProps) {
  const { t, locale } = useT()
  const { title: titleKey, body: bodyKey } = MESSAGES[reason]
  const home = user ? '/' : withLang('/', locale)

  return (
    <ViewerErrorShell
      user={user}
      icon={<BrokenFileIcon />}
      title={t(titleKey)}
      body={t(bodyKey)}
      screenCaptureError={screenCaptureError}
      screenCaptureState={reason === 'link-suspended' ? reason : undefined}
      appOrigin={appOrigin}
      actions={
        <Button asChild>
          <Link to={appOrigin ? new URL(home, appOrigin).toString() : home}>
            {t('unavailable.back')}
          </Link>
        </Button>
      }
    />
  )
}
