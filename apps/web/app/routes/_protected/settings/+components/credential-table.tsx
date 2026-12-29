import type { ReactNode } from 'react'
import { TableEmptyRow } from '~/components/form/table-empty-row'
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from '@artifactshare/ui/table'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'

export function CredentialTable({
  children,
  empty,
  emptyMessage,
  createdLabel = 'team.tokens.table.created',
}: {
  children: ReactNode
  empty: boolean
  emptyMessage: string
  createdLabel?: TKey
}) {
  const { t } = useT()
  return (
    <Table className="[&_td]:whitespace-normal">
      <TableHeader>
        <TableRow>
          <TableHead>{t('team.tokens.table.name')}</TableHead>
          <TableHead className="max-phone:hidden">{t(createdLabel)}</TableHead>
          <TableHead className="max-nav:hidden">
            {t('team.tokens.table.lastUsed')}
          </TableHead>
          <TableHead className="text-right">
            {t('team.tokens.table.actions')}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {children}
        {empty ? (
          <TableEmptyRow colSpan={4}>{emptyMessage}</TableEmptyRow>
        ) : null}
      </TableBody>
    </Table>
  )
}
