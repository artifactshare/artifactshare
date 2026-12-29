import { useSettingsEntryChangeIgnoringReplace } from '~/hooks/use-settings-entry-change-ignoring-replace'
import {
  ArrowSquareOutIcon,
  GithubLogoIcon,
  WarningIcon,
} from '@phosphor-icons/react'
import { useState } from 'react'
import { useFetcher, Link } from 'react-router'
import { ConfirmActionDialog } from './confirm-action-dialog'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { StatusBanner, settingsNotice } from './settings-banner'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { Button } from '@artifactshare/ui/button'
import { Badge } from '@artifactshare/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@artifactshare/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from '@artifactshare/ui/empty'
import { SettingsSection } from '~/components/form/settings-section'
import type { action } from '../_content/integrations'
import { useFetcherResult } from '~/hooks/use-fetcher-result'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import type { GitHubInstallationListItem } from '~/services/github-app/github-installations.server'

const INSTALL_PATH = '/integrations/github/install'

function manageUrl(installation: GitHubInstallationListItem) {
  return installation.accountType === 'Organization'
    ? `https://github.com/organizations/${encodeURIComponent(installation.accountLogin)}/settings/installations/${installation.installationId}`
    : `https://github.com/settings/installations/${installation.installationId}`
}

export function GitHubInstallations({
  installations: loaded,
}: {
  installations: GitHubInstallationListItem[]
}) {
  const { t } = useT()
  const fetcher = useFetcher<typeof action>()
  useSettingsEntryChangeIgnoringReplace(fetcher.reset)
  const [selected, setSelected] = useState<GitHubInstallationListItem | null>(
    null,
  )
  const [open, setOpen] = useState(false)
  const pending = fetcher.state !== 'idle'
  const result = pending ? undefined : fetcher.data
  useFetcherResult(fetcher, (data) => {
    if (data.ok) setOpen(false)
  })
  const unlinkedId =
    result?.ok && result.intent === 'unlink-github'
      ? result.installationId
      : undefined
  const installations = loaded.filter(
    (installation) => installation.installationId !== unlinkedId,
  )
  const dialogRendered =
    open &&
    selected !== null &&
    installations.some(
      (installation) => installation.installationId === selected.installationId,
    )
  return (
    <SettingsSection
      headingId="github-heading"
      title={t('team.integrations.github.title')}
      description={t('team.integrations.github.body')}
    >
      {result?.ok && <StatusBanner status={result.code} />}
      {result && !result.ok && !dialogRendered && (
        <UnlinkFailure selected={selected} code={result.code} />
      )}
      {dialogRendered && (
        <UnlinkDialog
          selected={selected}
          fetcher={fetcher}
          close={(next) => {
            setOpen(next)
            if (!next && !pending && result && !result.ok) fetcher.reset()
          }}
        />
      )}
      {installations.length === 0 ? (
        <GitHubEmptyState />
      ) : (
        <>
          <Stack gap="3">
            {installations.map((installation) => (
              <InstallationCard
                key={installation.installationId}
                installation={installation}
                pending={
                  pending &&
                  selected?.installationId === installation.installationId
                }
                onUnlink={() => {
                  fetcher.reset()
                  setSelected(installation)
                  setOpen(true)
                }}
              />
            ))}
          </Stack>
          <div className="pt-4">
            <Button asChild variant="outline" size="sm">
              <Link to={INSTALL_PATH} reloadDocument>
                {t('team.integrations.github.addAnother')}
              </Link>
            </Button>
          </div>
        </>
      )}
    </SettingsSection>
  )
}

function InstallationCard({
  installation,
  pending,
  onUnlink,
}: {
  installation: GitHubInstallationListItem
  pending: boolean
  onUnlink: () => void
}) {
  const { locale, t } = useT()
  const formatRelative = useRelativeTime()
  const time = formatRelative(installation.linkedAt, locale)
  const accountKind = t(
    installation.accountType === 'Organization'
      ? 'team.integrations.github.organization'
      : 'team.integrations.github.user',
  )
  const linked = installation.linkedByName
    ? t('team.integrations.github.linkedBy', {
        time,
        name: installation.linkedByName,
      })
    : t('team.integrations.github.linked', { time })
  return (
    <Card size="sm">
      <CardHeader>
        <Inline gap="3" align="center">
          <span
            className="bg-muted grid size-9 shrink-0 place-items-center rounded-[var(--r-md)] [&_svg]:size-5.5"
            aria-hidden="true"
          >
            <GithubLogoIcon size={22} />
          </span>
          <div className="min-w-0">
            <CardTitle className="truncate">
              {installation.accountLogin}
            </CardTitle>
            <CardDescription>
              {accountKind} · {linked}
            </CardDescription>
          </div>
        </Inline>
      </CardHeader>
      {installation.suspended ? (
        <CardContent className="border-warning/30 bg-warning-soft border-t py-3">
          <Inline gap="2" align="start">
            <WarningIcon
              className="text-warning size-4 shrink-0"
              aria-hidden="true"
            />
            <p className="text-foreground text-sm">
              {t('team.integrations.github.suspendedBody')}
            </p>
          </Inline>
        </CardContent>
      ) : null}
      <CardFooter className="max-stack:items-stretch max-stack:flex-col justify-between gap-[var(--spacing-3)]">
        <Badge variant={installation.suspended ? 'warning' : 'success'}>
          {t(
            installation.suspended
              ? 'team.integrations.github.suspended'
              : 'team.integrations.github.state',
          )}
        </Badge>
        <div className="max-stack:grid max-stack:grid-cols-2 flex gap-2">
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="max-stack:w-full"
          >
            <a href={manageUrl(installation)} target="_blank" rel="noreferrer">
              {t('team.integrations.github.manage')}
              <ArrowSquareOutIcon aria-hidden="true" />
            </a>
          </Button>
          <Button
            id={`unlink-github-${installation.installationId}`}
            type="button"
            className="max-stack:w-full"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={onUnlink}
          >
            {t('team.integrations.github.unlink')}
          </Button>
        </div>
      </CardFooter>
    </Card>
  )
}

function GitHubEmptyState() {
  const { t } = useT()
  return (
    <Empty>
      <EmptyHeader>
        <EmptyDescription>
          {t('team.integrations.github.empty')}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild size="sm">
          <Link to={INSTALL_PATH} reloadDocument>
            {t('team.integrations.github.connect')}
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  )
}

function UnlinkFailure({
  selected,
  code,
}: {
  selected: GitHubInstallationListItem | null
  code: string
}) {
  const { t } = useT()
  return (
    <NoticeBanner kind="error">
      {selected && (
        <p>
          {t('team.integrations.github.unlinkFailed', {
            name: selected.accountLogin,
          })}
        </p>
      )}
      <p>{t(settingsNotice(code).message)}</p>
    </NoticeBanner>
  )
}

function UnlinkDialog({
  selected,
  fetcher,
  close,
}: {
  selected: GitHubInstallationListItem
  fetcher: ReturnType<typeof useFetcher<typeof action>>
  close: (open: boolean) => void
}) {
  const { t } = useT()
  const pending = fetcher.state !== 'idle'
  const result = pending ? undefined : fetcher.data
  return (
    <ConfirmActionDialog
      open
      awaitResult
      destructive
      pending={pending}
      returnFocusId={`unlink-github-${selected.installationId}`}
      fallbackFocusId="github-heading"
      onOpenChange={close}
      title={t('team.integrations.github.unlinkTitle', {
        name: selected.accountLogin,
      })}
      description={t('team.integrations.github.unlinkBody')}
      action={t(
        result && !result.ok
          ? 'dialog.retry'
          : 'team.integrations.github.unlink',
      )}
      pendingLabel={t('team.integrations.github.unlinking')}
      result={result && !result.ok && <StatusBanner status={result.code} />}
      onConfirm={() => {
        void fetcher.submit(
          { intent: 'unlink-github', installationId: selected.installationId },
          { method: 'post' },
        )
      }}
    />
  )
}
