import { cn } from '@artifactshare/ui/utils'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { TableEmptyRow } from '~/components/form/table-empty-row'
import { Link } from 'react-router'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@artifactshare/ui/table'
import { VisibilityChip } from '~/components/app/visibility-chip'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import { formatBytes } from '~/lib/format'
import { shortVisibilityLabelKey } from '~/lib/visibility-labels'
import type { Visibility } from '~/lib/shareable-types'
import type { InventoryArtifactEntry } from '~/lib/team-management'

const ARTIFACT_HEADERS = [
  'team.inventory.name',
  'team.inventory.owner',
  'team.inventory.location',
  'team.inventory.scope',
  'team.inventory.size',
  'team.inventory.updated',
] as const

export function visibilityLabel(
  v: Visibility,
  t: ReturnType<typeof useT>['t'],
) {
  return t(shortVisibilityLabelKey(v))
}

export function ArtifactsTable({
  rows,
  locale,
}: {
  rows: InventoryArtifactEntry[]
  locale: 'ja' | 'en'
}) {
  const formatRelative = useRelativeTime()
  const { t } = useT()
  return (
    <>
      <Table className="content-narrow:hidden">
        <TableHeader>
          <TableRow>
            {ARTIFACT_HEADERS.map((key) => (
              <TableHead key={key}>{t(key)}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <ArtifactRow key={row.id} row={row} locale={locale} />
          ))}
          {!rows.length ? (
            <TableEmptyRow colSpan={ARTIFACT_HEADERS.length}>
              {t('team.inventory.empty')}
            </TableEmptyRow>
          ) : null}
        </TableBody>
      </Table>
      <div className="content-narrow:block content-narrow:space-y-3 hidden">
        {!rows.length ? (
          <p className="text-muted-foreground py-6 text-center text-sm">
            {t('team.inventory.empty')}
          </p>
        ) : null}
        {rows.map((row) => (
          <article
            key={row.id}
            className="border-border bg-card rounded-lg border p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <Link
                className="text-link min-w-0 font-medium [overflow-wrap:anywhere] underline"
                to={`/a/${row.id}`}
              >
                {row.name}
              </Link>
              <VisibilityChip
                visibility={row.visibility}
                label={visibilityLabel(row.visibility, t)}
              />
            </div>
            <dl className="text-muted-foreground mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <dt className="text-xs">{t('team.inventory.owner')}</dt>
                <dd>{row.owner.name ?? row.owner.email}</dd>
              </div>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <dt className="text-xs">{t('team.inventory.location')}</dt>
                <dd>
                  {row.location.kind === 'inbox'
                    ? t('team.inventory.home')
                    : row.location.name}
                </dd>
              </div>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <dt className="text-xs">{t('team.inventory.size')}</dt>
                <dd>
                  {row.sizeBytes == null ? '—' : formatBytes(row.sizeBytes)}
                </dd>
              </div>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <dt className="text-xs">{t('team.inventory.updated')}</dt>
                <dd>{formatRelative(row.updatedAt, locale)}</dd>
              </div>
            </dl>
            <Link
              className="text-link mt-3 inline-block text-sm underline"
              to={`/a/${row.id}`}
            >
              {t('team.inventory.open')}
            </Link>
          </article>
        ))}
      </div>
    </>
  )
}

function ArtifactRow({
  row,
  locale,
}: {
  row: InventoryArtifactEntry
  locale: 'ja' | 'en'
}) {
  const formatRelative = useRelativeTime()
  const { t } = useT()
  return (
    <TableRow>
      <TableCell className="w-full max-w-0 min-w-48">
        <Link
          className={cn(inlineLinkClassName, 'block truncate')}
          title={row.name}
          to={`/a/${row.id}`}
        >
          {row.name}
        </Link>
      </TableCell>
      <TableCell>
        <span
          className="block max-w-40 truncate"
          title={row.owner.name ?? row.owner.email}
        >
          {row.owner.name ?? row.owner.email}
        </span>
      </TableCell>
      <TableCell>
        <span
          className="block max-w-40 truncate"
          title={
            row.location.kind === 'inbox'
              ? t('team.inventory.home')
              : row.location.name
          }
        >
          {row.location.kind === 'inbox'
            ? t('team.inventory.home')
            : row.location.name}
        </span>
      </TableCell>
      <TableCell>
        <VisibilityChip
          visibility={row.visibility}
          label={visibilityLabel(row.visibility, t)}
        />
      </TableCell>
      <TableCell>
        {row.sizeBytes == null ? '—' : formatBytes(row.sizeBytes)}
      </TableCell>
      <TableCell>{formatRelative(row.updatedAt, locale)}</TableCell>
    </TableRow>
  )
}
