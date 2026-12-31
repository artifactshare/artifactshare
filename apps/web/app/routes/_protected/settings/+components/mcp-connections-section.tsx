import { useState, type ReactNode } from 'react'
import { useFetcher } from 'react-router'
import { useRelativeTime } from '~/components/app/render-clock'
import { SettingsSection } from '~/components/form/settings-section'
import { TeamMuted } from '~/components/form/team-muted'
import { Button } from '@artifactshare/ui/button'
import { FieldError } from '@artifactshare/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import { TableCell, TableRow } from '@artifactshare/ui/table'
import { useT } from '~/hooks/use-t'
import { mcpAccessSchema, type McpConnection } from '~/lib/mcp-connection'
import type { ChangeMcpAccessAction } from '../_content/tokens'
import { CredentialTable } from './credential-table'
import { RevokeDialog, type RevokeTarget } from './revoke-dialog'

type Open = (target: RevokeTarget, triggerId: string) => void

export function McpConnectionsSection({
  connections,
  notice,
  onDisconnected,
}: {
  connections: McpConnection[]
  notice: ReactNode
  onDisconnected: (message: string) => void
}) {
  const { t } = useT()
  const [dialog, setDialog] = useState<{
    target: RevokeTarget
    triggerId: string
  } | null>(null)
  const open: Open = (target, triggerId) => setDialog({ target, triggerId })
  return (
    <SettingsSection
      headingId="mcp-connections-heading"
      title={t('settings.mcp.title')}
      description={
        connections.length > 0 ? (
          <>
            {t('settings.mcp.body')} {t('settings.mcp.accessBody')}
          </>
        ) : (
          t('settings.mcp.body')
        )
      }
      actions={
        connections.length > 1 ? (
          <DisconnectAll
            id="disconnect-all-mcp-desktop"
            className="max-stack:hidden"
            onDisconnect={open}
          />
        ) : undefined
      }
    >
      {notice}
      <CredentialTable
        empty={connections.length === 0}
        emptyMessage={t('settings.mcp.empty')}
        createdLabel="settings.mcp.allowedAt"
      >
        {connections.map((connection) => (
          <ConnectionRow
            key={connection.clientId}
            connection={connection}
            onDisconnect={open}
          />
        ))}
      </CredentialTable>
      {connections.length > 1 ? (
        <DisconnectAll
          id="disconnect-all-mcp-phone"
          className="stack:hidden max-sm:min-h-11"
          onDisconnect={open}
        />
      ) : null}
      {dialog ? (
        <RevokeDialog
          target={dialog.target}
          onRevoked={() =>
            onDisconnected(
              'name' in dialog.target
                ? t('settings.mcp.disconnected', { name: dialog.target.name })
                : t('settings.mcp.disconnectedAll'),
            )
          }
          fallbackFocusId="mcp-connections-heading"
          returnFocusId={dialog.triggerId}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </SettingsSection>
  )
}

function DisconnectAll({
  id,
  className,
  onDisconnect,
}: {
  id: string
  className: string
  onDisconnect: Open
}) {
  const { t } = useT()
  return (
    <Button
      variant="outline"
      size="sm"
      type="button"
      id={id}
      className={className}
      onClick={() => onDisconnect({ intent: 'disconnect-all-mcp' }, id)}
    >
      {t('settings.mcp.disconnectAll')}
    </Button>
  )
}

function ConnectionRow({
  connection,
  onDisconnect,
}: {
  connection: McpConnection
  onDisconnect: Open
}) {
  const { locale, t } = useT()
  const formatRelative = useRelativeTime()
  const { clientId, name } = connection
  const when = (at: string | null) =>
    at ? formatRelative(at, locale) : t('settings.mcp.noRecord')
  return (
    <TableRow>
      <TableCell>
        <div className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
          <span className="font-medium">{name}</span>
          <TeamMuted className="nav:hidden">
            {t('team.tokens.table.lastUsed')}: {when(connection.lastUsedAt)}
          </TeamMuted>
          <AccessSelect connection={connection} />
        </div>
      </TableCell>
      <TableCell className="max-phone:hidden">
        <TeamMuted>{when(connection.connectedAt)}</TeamMuted>
      </TableCell>
      <TableCell className="max-nav:hidden">
        <TeamMuted>{when(connection.lastUsedAt)}</TeamMuted>
      </TableCell>
      <TableCell>
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            type="button"
            id={`disconnect-mcp-${clientId}`}
            className="max-sm:min-h-11"
            aria-label={`${t('settings.mcp.disconnect')} ${name}`}
            onClick={(event) =>
              onDisconnect(
                { intent: 'disconnect-mcp', clientId, name },
                event.currentTarget.id,
              )
            }
          >
            {t('settings.mcp.disconnect')}
          </Button>
        </div>
      </TableCell>
    </TableRow>
  )
}

function AccessSelect({ connection }: { connection: McpConnection }) {
  const { t } = useT()
  const fetcher = useFetcher<ChangeMcpAccessAction>()
  const pending = fetcher.state !== 'idle'
  const chosen = mcpAccessSchema.safeParse(fetcher.formData?.get('access'))
  const access = chosen.success ? chosen.data : connection.access
  const failed = !pending && fetcher.data?.ok === false
  const errorId = `mcp-access-error-${connection.clientId}`
  return (
    <>
      <div className="flex items-center gap-2">
        <TeamMuted aria-hidden>{t('team.tokens.cli.preset')}</TeamMuted>
        <Select
          value={access}
          onValueChange={(value) =>
            void fetcher.submit(
              {
                intent: 'set-mcp-access',
                clientId: connection.clientId,
                access: value,
              },
              { method: 'post', action: '/settings/tokens' },
            )
          }
        >
          <SelectTrigger
            size="sm"
            className="max-sm:min-h-11"
            aria-label={t('settings.mcp.access', { name: connection.name })}
            aria-invalid={failed || undefined}
            aria-describedby={failed ? errorId : undefined}
          >
            <SelectValue>{t(`settings.mcp.access.${access}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {mcpAccessSchema.options.map((option) => (
              <SelectItem key={option} value={option}>
                {t(`settings.mcp.access.${option}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {failed ? (
        <FieldError id={errorId}>{t('settings.mcp.access.failed')}</FieldError>
      ) : null}
    </>
  )
}
