import { useState, type ReactNode } from 'react'
import { Button } from '@artifactshare/ui/button'
import { TableCell, TableRow } from '@artifactshare/ui/table'
import { useRelativeTime } from '~/components/app/render-clock'
import { SettingsSection } from '~/components/form/settings-section'
import { TeamMuted } from '~/components/form/team-muted'
import { useT } from '~/hooks/use-t'
import type { AppSignIn } from '~/lib/installed-apps'
import { CredentialTable } from './credential-table'
import { RevokeDialog, type RevokeTarget } from './revoke-dialog'

const HEADING_ID = 'app-sign-ins-heading'

type Open = (target: RevokeTarget, triggerId: string) => void

export function AppSignInsSection({
  signIns,
  notice,
  onSignedOut,
}: {
  signIns: AppSignIn[]
  notice: ReactNode
  onSignedOut: (message: string) => void
}) {
  const { t } = useT()
  const [dialog, setDialog] = useState<{
    target: RevokeTarget
    triggerId: string
  } | null>(null)
  const [hasSignedOut, setHasSignedOut] = useState(false)
  if (signIns.length === 0 && !hasSignedOut && !dialog) return null
  const open: Open = (target, triggerId) => setDialog({ target, triggerId })
  return (
    <SettingsSection
      headingId={HEADING_ID}
      title={t('settings.apps.title')}
      description={t('settings.apps.body')}
      actions={
        signIns.length > 1 ? (
          <SignOutAll
            id="sign-out-all-apps-desktop"
            className="max-stack:hidden"
            onSignOut={open}
          />
        ) : undefined
      }
    >
      {notice}
      <CredentialTable
        empty={signIns.length === 0}
        emptyMessage={t('settings.apps.empty')}
        createdLabel="settings.apps.signedInAt"
      >
        {signIns.map((signIn) => (
          <SignInRow
            key={signIn.id}
            signIn={signIn}
            hasOthers={signIns.length > 1}
            onSignOut={open}
          />
        ))}
      </CredentialTable>
      {signIns.length > 1 ? (
        <SignOutAll
          id="sign-out-all-apps-phone"
          className="stack:hidden max-sm:min-h-11"
          onSignOut={open}
        />
      ) : null}
      {dialog ? (
        <RevokeDialog
          target={dialog.target}
          onRevoked={() => {
            setHasSignedOut(true)
            onSignedOut(
              'name' in dialog.target
                ? t(
                    'hasOthers' in dialog.target && dialog.target.hasOthers
                      ? 'settings.apps.signedOutWithOthers'
                      : 'settings.apps.signedOut',
                    { name: dialog.target.name },
                  )
                : t('settings.apps.signedOutAll'),
            )
          }}
          fallbackFocusId={HEADING_ID}
          returnFocusId={dialog.triggerId}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </SettingsSection>
  )
}

function SignOutAll({
  id,
  className,
  onSignOut,
}: {
  id: string
  className: string
  onSignOut: Open
}) {
  const { t } = useT()
  return (
    <Button
      variant="outline"
      size="sm"
      type="button"
      id={id}
      aria-describedby={HEADING_ID}
      className={className}
      onClick={() => onSignOut({ intent: 'sign-out-all-apps' }, id)}
    >
      {t('settings.apps.signOutAll')}
    </Button>
  )
}

function SignInRow({
  signIn,
  hasOthers,
  onSignOut,
}: {
  signIn: AppSignIn
  hasOthers: boolean
  onSignOut: Open
}) {
  const { locale, t } = useT()
  const formatRelative = useRelativeTime()
  const name = signIn.deviceName ?? t('settings.apps.unnamed')
  const triggerId = `sign-out-app-${signIn.id}`
  const when = (at: string | null) =>
    at ? formatRelative(at, locale) : t('settings.mcp.noRecord')
  return (
    <TableRow>
      <TableCell>
        <div className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
          <span className="font-medium">{name}</span>
          <TeamMuted>{signIn.appName}</TeamMuted>
          <TeamMuted className="nav:hidden">
            {t('team.tokens.table.lastUsed')}: {when(signIn.lastUsedAt)}
          </TeamMuted>
        </div>
      </TableCell>
      <TableCell className="max-phone:hidden">
        <TeamMuted>{when(signIn.signedInAt)}</TeamMuted>
      </TableCell>
      <TableCell className="max-nav:hidden">
        <TeamMuted>{when(signIn.lastUsedAt)}</TeamMuted>
      </TableCell>
      <TableCell>
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            type="button"
            id={triggerId}
            className="max-sm:min-h-11"
            aria-label={`${t('settings.apps.signOut')} ${name}`}
            onClick={() =>
              onSignOut(
                {
                  intent: 'sign-out-app',
                  signInId: signIn.id,
                  name,
                  hasOthers,
                },
                triggerId,
              )
            }
          >
            {t('settings.apps.signOut')}
          </Button>
        </div>
      </TableCell>
    </TableRow>
  )
}
