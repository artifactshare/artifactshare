import { useState } from 'react'
import { CLI_INVOCATION } from '@artifactshare/contract'
import { Link, useRevalidator } from 'react-router'
import {
  ArrowUpRightIcon,
  ChatsCircleIcon,
  CheckCircleIcon,
  TerminalWindowIcon,
} from '@phosphor-icons/react'
import { Button } from '@artifactshare/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@artifactshare/ui/popover'
import { ArtifactLink } from '~/components/app/artifact-link'
import { ConnectorUrlCopy } from '~/components/app/connector-url-copy'
import { CopyableCodeBlock } from '~/components/app/copyable-code-block'
import { useEventListener } from '~/hooks/use-event-listener'
import { useT } from '~/hooks/use-t'
import { ANALYTICS_EVENTS } from '~/lib/analytics/events'
import { trackEvent } from '~/lib/analytics/track.client'
import { CONNECT_CHATGPT_ANCHOR, withLang } from '~/lib/connect-link'
import { CLAUDE_INSTALL_URL } from '~/lib/connect-content'
import { MCP_CONNECTOR_URL } from '~/lib/mcp-metadata'
import type { HomeAiEntry } from '~/lib/home-ai-entry'
import { cn } from '@artifactshare/ui/utils'

const CLI_INIT_COMMAND = `${CLI_INVOCATION} init`

export function AiRoutes({
  detailed,
  primary = false,
  chatBody,
  onStart,
}: {
  detailed: boolean
  primary?: boolean
  chatBody?: string
  onStart: () => void
}) {
  const { locale, t } = useT()
  const trackConnectStarted = (channel: 'mcp' | 'cli') => {
    trackEvent(ANALYTICS_EVENTS.aiConnectStarted, { channel })
    onStart()
  }
  const bodyClassName = cn(
    'text-muted-foreground m-0',
    detailed ? 'text-sm' : 'text-xs',
  )
  return (
    <ul className="divide-border m-0 flex list-none flex-col divide-y p-0">
      <li className="flex items-start gap-3 py-4">
        <ChatsCircleIcon
          size={20}
          className="text-muted-foreground mt-0.5 shrink-0"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-sm font-semibold">
            {t('home.ai.chatTitle')}
          </h3>
          <p className={bodyClassName}>{chatBody ?? t('home.ai.chatBody')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant={primary ? 'default' : 'outline'} asChild>
              <a
                href={CLAUDE_INSTALL_URL}
                target="_blank"
                rel="noreferrer"
                onClick={() => trackConnectStarted('mcp')}
              >
                {t('home.ai.addToClaude')}
                <ArrowUpRightIcon size={12} aria-hidden="true" />
              </a>
            </Button>
            <Button size="sm" variant="link" asChild>
              <Link to={withLang('/connect', locale, CONNECT_CHATGPT_ANCHOR)}>
                {t('home.ai.chatgptSteps')}
              </Link>
            </Button>
          </div>
          {detailed ? (
            <div className="mt-3">
              <p className="text-muted-foreground mt-0 mb-1 text-xs">
                {t('home.ai.connectorUrlLabel')}
              </p>
              <ConnectorUrlCopy
                url={MCP_CONNECTOR_URL}
                onCopy={() => trackConnectStarted('mcp')}
              />
            </div>
          ) : null}
        </div>
      </li>
      <li className="flex items-start gap-3 py-4">
        <TerminalWindowIcon
          size={20}
          className="text-muted-foreground mt-0.5 shrink-0"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-sm font-semibold">
            {t('home.ai.agentTitle')}
          </h3>
          <p className={bodyClassName}>{t('home.ai.agentBody')}</p>
          <CopyableCodeBlock
            compact
            code={CLI_INIT_COMMAND}
            name={t('home.ai.agentCommandName')}
            labels={{
              copy: t('skills.copy.copy'),
              copied: t('skills.copy.copied'),
              failed: t('skills.copy.failed'),
            }}
            onCopy={() => trackConnectStarted('cli')}
          />
        </div>
      </li>
    </ul>
  )
}

export function HomeAiConnectButton({
  entry,
  firstRun,
  onStart,
}: {
  entry: HomeAiEntry
  firstRun: boolean
  onStart: () => void
}) {
  const { locale, t } = useT()
  const [open, setOpen] = useState(false)
  if (firstRun) return null
  if (entry.kind !== 'connect' && entry.kind !== 'waiting') return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline">
          {t('home.ai.connect')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        aria-labelledby="home-ai-connect-title"
        onKeyDownCapture={(event) => {
          if (event.key === 'Escape') setOpen(false)
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement)
            event.currentTarget.focus()
        }}
        className="w-96 max-w-(--radix-popover-content-available-width) pb-3"
      >
        <h2 id="home-ai-connect-title" className="m-0 text-sm font-semibold">
          {t('home.ai.popoverTitle')}
        </h2>
        {entry.kind === 'waiting' ? (
          <p className="text-muted-foreground mt-1 mb-0 text-xs">
            {t('home.ai.waitingLead')}
          </p>
        ) : null}
        <AiRoutes detailed={false} onStart={onStart} />
        <div className="border-border border-t pt-3">
          <Button size="sm" variant="link" className="px-0" asChild>
            <Link to={withLang('/connect', locale)}>
              {t('home.ai.allSteps')}
            </Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function HomeAiFirstRun({
  waiting,
  onStart,
}: {
  waiting: boolean
  onStart: () => void
}) {
  const { t } = useT()
  return (
    <section
      aria-labelledby="home-ai-first-run-heading"
      className="border-border mb-6 rounded-[var(--r-lg)] border px-5 pt-5 pb-1"
    >
      <h2
        id="home-ai-first-run-heading"
        className="m-0 text-base font-semibold"
      >
        {t(waiting ? 'home.ai.waitingTitle' : 'home.ai.firstRunTitle')}
      </h2>
      <p className="text-muted-foreground mt-1 mb-0 text-sm">
        {t(waiting ? 'home.ai.waitingLead' : 'home.ai.firstRunLead')}
      </p>
      <AiRoutes detailed onStart={onStart} />
    </section>
  )
}

export function HomeAiArrived({ entry }: { entry: HomeAiEntry }) {
  const { t } = useT()
  if (entry.kind !== 'arrived') return null
  const { file } = entry
  return (
    <div
      role="status"
      className="bg-muted mb-6 flex items-start gap-3 rounded-[var(--r-md)] px-4 py-3 text-sm"
    >
      <CheckCircleIcon
        size={18}
        className="text-success mt-0.5 shrink-0"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="m-0 font-medium">{t('home.ai.arrived')}</p>
        <p className="text-muted-foreground m-0 truncate">{file.title}</p>
      </div>
      <ArtifactLink
        className="text-link text-sm font-medium no-underline hover:underline"
        artifactId={file.id}
      >
        {t('home.ai.open')}
      </ArtifactLink>
    </div>
  )
}

export function useHomeAiReturnRefresh(entry: HomeAiEntry) {
  const [connectStarted, setConnectStarted] = useState(false)
  useRevalidateOnReturn(
    entry.kind === 'waiting' || (entry.kind === 'connect' && connectStarted),
  )
  return () => setConnectStarted(true)
}

export function useRevalidateOnReturn(enabled: boolean) {
  const revalidator = useRevalidator()
  const revalidate = () => {
    if (document.visibilityState !== 'visible') return
    if (revalidator.state !== 'idle') return
    void revalidator.revalidate()
  }
  useEventListener(enabled ? 'window' : null, 'focus', revalidate)
  useEventListener(enabled ? 'document' : null, 'visibilitychange', revalidate)
}
