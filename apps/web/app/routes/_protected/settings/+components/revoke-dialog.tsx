import { useFetcher } from 'react-router'
import { useFetcherResult } from '~/hooks/use-fetcher-result'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import type { RevokeCredentialAction } from '../_content/tokens'
import { ConfirmActionDialog } from './confirm-action-dialog'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'

export type RevokeTarget =
  | { intent: 'revoke'; tokenId: string; name: string }
  | { intent: 'revoke-cli-family'; familyId: string; name: string }
  | { intent: 'revoke-all-cli-families' }
  | { intent: 'disconnect-mcp'; clientId: string; name: string }
  | { intent: 'disconnect-all-mcp' }
  | {
      intent: 'sign-out-app'
      signInId: string
      name: string
      hasOthers: boolean
    }
  | { intent: 'sign-out-all-apps' }

const REVOKE = {
  title: 'team.tokens.revoke.title',
  action: 'team.tokens.revoke',
  pending: 'team.tokens.revoke.pending',
  failed: 'team.tokens.revoke.failed',
} as const
const DISCONNECT = {
  title: 'settings.mcp.disconnect.title',
  body: 'settings.mcp.disconnect.body',
  action: 'settings.mcp.disconnect',
  pending: 'settings.mcp.disconnecting',
  failed: 'settings.mcp.disconnect.failed',
} as const
const SIGN_OUT = {
  title: 'settings.apps.signOut.title',
  body: 'settings.apps.signOut.body',
  action: 'settings.apps.signOut',
  pending: 'settings.apps.signingOut',
  failed: 'settings.apps.signOut.failed',
} as const
const SIGN_OUT_CLI = {
  ...SIGN_OUT,
  title: 'settings.cli.signOut.title',
  body: 'team.tokens.cli.revoke.body',
} as const
const COPY = {
  revoke: { ...REVOKE, body: 'team.tokens.revoke.body' },
  'revoke-cli-family': SIGN_OUT_CLI,
  'revoke-all-cli-families': {
    ...SIGN_OUT_CLI,
    title: 'team.tokens.cli.revokeAllConfirm.title',
    body: 'team.tokens.cli.revokeAllConfirm.body',
    action: 'team.tokens.cli.revokeAllConfirm.action',
  },
  'disconnect-mcp': DISCONNECT,
  'disconnect-all-mcp': {
    ...DISCONNECT,
    title: 'settings.mcp.disconnectAll.title',
    body: 'settings.mcp.disconnectAll.body',
    action: 'settings.mcp.disconnectAll',
  },
  'sign-out-app': SIGN_OUT,
  'sign-out-all-apps': {
    ...SIGN_OUT,
    title: 'settings.apps.signOutAll.title',
    body: 'settings.apps.signOutAll.body',
    action: 'settings.apps.signOutAll',
  },
} satisfies Record<
  RevokeTarget['intent'],
  Record<'title' | 'body' | 'action' | 'pending' | 'failed', TKey>
>

export function RevokeDialog({
  target,
  onClose,
  onAlreadyRevoked,
  onRevoked,
  returnFocusId,
  fallbackFocusId,
}: {
  target: RevokeTarget
  onClose: () => void
  onRevoked: () => void
  onAlreadyRevoked?: () => void
  fallbackFocusId: string
  returnFocusId: string
}) {
  const { t } = useT()
  const fetcher = useFetcher<RevokeCredentialAction>()
  const result = fetcher.state === 'idle' ? fetcher.data?.code : undefined
  useFetcherResult(fetcher, ({ code }) => {
    if (code === 'revoked') onRevoked()
    if (code === 'cli-revoke-noop') onAlreadyRevoked?.()
    if (code === 'revoked' || code === 'cli-revoke-noop') onClose()
  })
  const copy = COPY[target.intent]
  const name = 'name' in target ? target.name : ''
  const body =
    target.intent === 'sign-out-app' && target.hasOthers
      ? 'settings.apps.signOut.bodyWithOthers'
      : copy.body
  const unavailable = result === 'revoke-unavailable'
  let actionLabel: string | null = t(copy.action)
  let banner
  if (unavailable) {
    actionLabel = null
    banner = (
      <NoticeBanner kind="warning" urgent>
        {t('team.tokens.revoke.unavailable')}
      </NoticeBanner>
    )
  } else if (result && !fetcher.data?.ok) {
    actionLabel = t('dialog.retry')
    banner = (
      <NoticeBanner kind="error">
        {t(
          result === 'submission-interrupted'
            ? 'settings.submissionInterrupted'
            : copy.failed,
        )}
      </NoticeBanner>
    )
  }
  return (
    <ConfirmActionDialog
      open
      destructive
      awaitResult
      fallbackFocusId={fallbackFocusId}
      returnFocusId={returnFocusId}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      contentClassName="max-h-dvh overflow-y-auto [overflow-wrap:anywhere]"
      title={t(copy.title, { name })}
      description={t(body, { name })}
      dismissLabel={unavailable ? t('common.close') : undefined}
      action={actionLabel}
      pendingLabel={t(copy.pending)}
      pending={fetcher.state !== 'idle'}
      result={banner}
      onConfirm={() => {
        const form = new FormData()
        form.set('intent', target.intent)
        if (target.intent === 'revoke') form.set('tokenId', target.tokenId)
        if (target.intent === 'revoke-cli-family')
          form.set('familyId', target.familyId)
        if (target.intent === 'disconnect-mcp')
          form.set('clientId', target.clientId)
        if (target.intent === 'sign-out-app')
          form.set('signInId', target.signInId)
        void fetcher.submit(form, {
          method: 'post',
          action: '/settings/tokens',
        })
      }}
    />
  )
}
