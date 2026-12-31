import { CredentialTable } from './credential-table'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { SettingsSection } from '~/components/form/settings-section'
import { TeamMuted } from '~/components/form/team-muted'
import { Button } from '@artifactshare/ui/button'
import { TableCell, TableRow } from '@artifactshare/ui/table'
import { useT } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'
import { useRelativeTime } from '~/components/app/render-clock'
import { appOfPublisherClient } from '~/lib/installed-apps'
import type { CliRefreshCredentialFamily } from '~/services/cli/cli-refresh-credentials.server'
import { RevokeDialog, type RevokeTarget } from './revoke-dialog'

export function CliSessionsSection({
  cliFamilies,
  notice,
  onRevoked,
}: {
  notice?: ReactNode
  onRevoked: (message: string) => void
  cliFamilies: CliRefreshCredentialFamily[]
}) {
  const [dialog, setDialog] = useState<{
    target: RevokeTarget
    triggerId: string
  } | null>(null)
  function open(target: RevokeTarget, triggerId: string) {
    setDialog({ target, triggerId })
  }
  const { locale, t } = useT()

  return (
    <SettingsSection
      headingId="cli-sessions-heading"
      title={t('settings.cli.title')}
      description={t('team.tokens.cli.body')}
      actions={
        cliFamilies.length > 1 ? (
          <Button
            className="max-stack:hidden"
            variant="outline"
            size="sm"
            type="button"
            id="revoke-all-desktop"
            aria-describedby="cli-sessions-heading"
            onClick={(event) =>
              open(
                { intent: 'revoke-all-cli-families' },
                event.currentTarget.id,
              )
            }
          >
            {t('team.tokens.cli.revokeAll')}
          </Button>
        ) : undefined
      }
    >
      {notice}
      <CredentialTable
        empty={cliFamilies.length === 0}
        emptyMessage={t('team.tokens.cli.empty')}
        createdLabel="settings.apps.signedInAt"
      >
        {cliFamilies.map((family) => (
          <CliFamilyRow
            key={family.familyId}
            onRevoke={open}
            family={family}
            locale={locale}
          />
        ))}
      </CredentialTable>
      {cliFamilies.length > 1 ? (
        <Button
          className="stack:hidden max-sm:min-h-11"
          variant="outline"
          size="sm"
          type="button"
          id="revoke-all-phone"
          aria-describedby="cli-sessions-heading"
          onClick={(event) =>
            open({ intent: 'revoke-all-cli-families' }, event.currentTarget.id)
          }
        >
          {t('team.tokens.cli.revokeAll')}
        </Button>
      ) : null}
      {dialog && (
        <RevokeDialog
          onRevoked={() =>
            onRevoked(
              'name' in dialog.target
                ? t('settings.cli.signedOut', { name: dialog.target.name })
                : t('settings.cli.signedOutAll'),
            )
          }
          target={dialog.target}
          fallbackFocusId="cli-sessions-heading"
          returnFocusId={dialog.triggerId}
          onClose={() => setDialog(null)}
          onAlreadyRevoked={() => {
            if ('name' in dialog.target)
              onRevoked(
                t('team.tokens.cli.alreadyRevoked', {
                  name: dialog.target.name,
                }),
              )
          }}
        />
      )}
    </SettingsSection>
  )
}

function CliFamilyRow({
  family,
  locale,
  onRevoke,
}: {
  onRevoke: (target: RevokeTarget, triggerId: string) => void
  family: CliRefreshCredentialFamily
  locale: Locale
}) {
  const formatRelative = useRelativeTime()
  const { t } = useT()
  const name =
    family.preset === 'publisher'
      ? (family.publisherClientName ?? t('team.tokens.cli.session'))
      : (family.deviceName ?? t('team.tokens.cli.session'))
  const id = ` · ${family.familyId.slice(-8)}`
  const identity = `${name}${id}`
  const isOldMeetingApp =
    appOfPublisherClient(family.publisherClientName ?? '') !== null
  return (
    <TableRow>
      <TableCell>
        <div className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
          <span className="font-medium">
            {name}
            <span className="text-muted-foreground font-normal">{id}</span>
          </span>
          <TeamMuted className="nav:hidden">
            {t('team.tokens.table.lastUsed')}:{' '}
            {family.lastUsedAt
              ? formatRelative(family.lastUsedAt, locale)
              : t('settings.mcp.noRecord')}
          </TeamMuted>
          <TeamMuted className="overflow-visible text-clip whitespace-normal">
            {t('team.tokens.cli.preset')}:{' '}
            {t(`team.tokens.cli.preset.${family.preset ?? 'unrestricted'}`)}
          </TeamMuted>
          {isOldMeetingApp ? (
            <TeamMuted className="overflow-visible text-clip whitespace-normal">
              {t('settings.cli.oldMeetingApp')}
            </TeamMuted>
          ) : null}
          {family.publisherClientId ? (
            <Link
              to={`/destinations/${encodeURIComponent(family.publisherClientId)}`}
              className="text-sm underline underline-offset-4 max-sm:py-2"
            >
              {t('destinations.settingsLink')}
            </Link>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="max-phone:hidden">
        <TeamMuted>{formatRelative(family.createdAt, locale)}</TeamMuted>
      </TableCell>
      <TableCell className="max-nav:hidden">
        <TeamMuted>
          {family.lastUsedAt
            ? formatRelative(family.lastUsedAt, locale)
            : t('settings.mcp.noRecord')}
        </TeamMuted>
      </TableCell>
      <TableCell>
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            type="button"
            id={`revoke-family-${family.familyId}`}
            className="max-sm:min-h-11"
            onClick={(event) =>
              onRevoke(
                {
                  intent: 'revoke-cli-family',
                  familyId: family.familyId,
                  name: identity,
                },
                event.currentTarget.id,
              )
            }
            aria-label={`${t('settings.apps.signOut')} ${identity}`}
          >
            {t('settings.apps.signOut')}
          </Button>
        </div>
      </TableCell>
    </TableRow>
  )
}
