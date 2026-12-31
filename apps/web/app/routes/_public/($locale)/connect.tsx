import { PublicHeader } from '~/components/app/public-header'
import type { ReactNode } from 'react'
import { ArrowUpRightIcon, InfoIcon, LinkIcon } from '@phosphor-icons/react'
import {
  CopyableCodeBlock,
  type CopyableCodeLabels,
} from '~/components/app/copyable-code-block'
import { Link } from 'react-router'
import { ConnectorUrlCopy } from '~/components/app/connector-url-copy'
import { GeminiConnectorSetup } from '~/components/app/gemini-connector-setup'
import { GuideMain, GuideShell } from '~/components/app/guide-shell'
import { PublicFooter } from '~/components/app/public-footer'
import {
  guideCalloutBodyClassName,
  guideCalloutClassName,
  guideCalloutIconClassName,
  guideChoiceHeadingClassName,
  guideChoiceItemSurfaceClassName,
  guideFocusRingClassName,
  guideFocusRingRoundedClassName,
  guideHeroClassName,
  guideLeadClassName,
  guideNotesSectionClassName,
  guideNotesTitleClassName,
  guideStepExtraClassName,
  guideStepLinkClassName,
  guideStepsClassName,
  guideStepSubstepsClassName,
  guideSubInlineLinksClassName,
} from '~/components/app/guide-styles'
import { GuideDisclosure } from '~/components/app/guide-disclosure'
import { GuideFreshness } from '~/components/app/guide-freshness'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { cn } from '@artifactshare/ui/utils'
import { useLocationHash } from '~/hooks/use-location-hash'
import { connectContent, type ConnectContent } from '~/lib/connect-content'
import { CONNECT_AI_AGENTS_ANCHOR, withLang } from '~/lib/connect-link'
import { socialMeta } from '~/lib/social-meta'
import { getShareWithAiPath } from '~/lib/share-with-ai-link'
import { APEX_HOST } from '~/lib/hosts'
import { type Locale } from '~/i18n/messages'
import { MCP_CONNECTOR_URL } from '~/lib/mcp-metadata'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import type { Route } from './+types/connect'
export function loader({ params }: Route.LoaderArgs) {
  return { locale: resolvePublicRouteLocale(params.locale) }
}

const EN_CANONICAL = `https://${APEX_HOST}/connect`
const JA_CANONICAL = `https://${APEX_HOST}/ja/connect`

export function connectMeta(locale: Locale) {
  const og = connectContent(locale).og
  const canonical = locale === 'ja' ? JA_CANONICAL : EN_CANONICAL
  const ogImageUrl = `https://${APEX_HOST}${withLang('/connect/og-image', locale)}`
  return [
    { title: og.title },
    { name: 'description', content: og.description },
    { tagName: 'link', rel: 'canonical', href: canonical },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'en',
      href: EN_CANONICAL,
    },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'ja',
      href: JA_CANONICAL,
    },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'x-default',
      href: EN_CANONICAL,
    },
    ...socialMeta({
      title: og.title,
      description: og.description,
      url: canonical,
      image: ogImageUrl,
      imageAlt: og.title,
    }),
  ]
}

export function meta({ loaderData }: Route.MetaArgs) {
  return connectMeta(loaderData?.locale ?? 'en')
}

const HOST_DOT: Record<string, string> = {
  claude: '#d97757',
  chatgpt: '#10a37f',
  gemini: '#4285f4',
  antigravity: '#00b95c',
  cursor: '#2e2e2e',
}

const hostChoiceClassName = cn(
  guideChoiceItemSurfaceClassName,
  guideFocusRingClassName,
  'text-foreground max-nav:p-3 flex min-h-14 items-center gap-3 px-4 py-3 text-base font-semibold no-underline',
  'aria-[current=true]:border-link aria-[current=true]:bg-link-soft',
)

const hostChoiceLabelClassName =
  'text-muted-foreground m-0 mb-2 text-sm font-semibold'

const connectSectionAnchorClassName = cn(
  'text-faint inline-flex opacity-0 transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out)] motion-reduce:transition-none',
  'group-hover/sectionhead:opacity-100 focus-visible:opacity-100',
  guideFocusRingRoundedClassName,
)

const connectStepGroupClassName =
  'mt-0 mb-[var(--spacing-3)] text-base font-semibold'

const connectOneClickCtaClassName = cn(
  'bg-primary text-primary-foreground inline-flex items-center gap-[var(--spacing-2)] rounded-[var(--r-md)] px-4 py-2.5 text-sm leading-none font-semibold no-underline shadow-[var(--shadow-sm)]',
  'transition-[background,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-out)] motion-reduce:transition-none',
  'hover:bg-primary-hover hover:shadow-[var(--shadow-md)]',
  guideFocusRingClassName,
  '[&_svg]:shrink-0 [&_svg]:opacity-90',
)

function highlightJson(code: string): ReactNode[] {
  const out: ReactNode[] = []
  const stringPattern = /"(?:[^"\\]|\\.)*"/y
  let offset = 0
  while (offset < code.length) {
    const ch = code.charAt(offset)
    if (ch === '"') {
      stringPattern.lastIndex = offset
      const match = stringPattern.exec(code)
      const str = match ? match[0] : ch
      let j = offset + str.length
      while (j < code.length && /\s/.test(code.charAt(j))) j++
      const isKey = code[j] === ':'
      out.push(
        <span
          key={`string-${offset}`}
          className={isKey ? 'text-foreground font-semibold' : 'text-link'}
        >
          {str}
        </span>,
      )
      offset += str.length
    } else if ('{}[]:,'.includes(ch)) {
      out.push(
        <span key={`punctuation-${offset}`} className="text-faint">
          {ch}
        </span>,
      )
      offset++
    } else {
      let j = offset
      while (j < code.length && !'"{}[]:,'.includes(code.charAt(j))) j++
      out.push(code.slice(offset, j))
      offset = j
    }
  }
  return out
}

function ConnectCodeBlock({
  code,
  filename,
  labels,
  plain,
}: {
  code: string
  filename: string
  labels: CopyableCodeLabels
  plain?: boolean
}) {
  return (
    <CopyableCodeBlock code={code} name={filename} labels={labels}>
      {plain ? code : highlightJson(code)}
    </CopyableCodeBlock>
  )
}

type Step = ConnectContent['hosts'][number]['steps'][number]

function StepText({ step }: { step: Step }) {
  if (typeof step === 'string') return <span>{step}</span>
  return (
    <span>
      {step.text}
      {step.link?.href.startsWith('/') ? (
        <Link to={step.link.href} className={guideStepLinkClassName}>
          {step.link.label}
        </Link>
      ) : step.link ? (
        <a
          href={step.link.href}
          target="_blank"
          rel="noopener noreferrer"
          className={guideStepLinkClassName}
        >
          {step.link.label}
          <ArrowUpRightIcon
            aria-hidden="true"
            size={14}
            className="ml-0.5 inline align-middle"
          />
        </a>
      ) : null}
      {step.after ?? ''}
    </span>
  )
}

function ConnectHostSection({
  host,
  selected,
  content,
  isJa,
}: {
  host: ConnectContent['hosts'][number]
  selected: boolean
  content: ConnectContent
  isJa: boolean
}) {
  return (
    <section
      id={host.id}
      className={cn(
        'border-border scroll-mt-scroll-anchor mt-8 border-t pt-8',
        selected ? 'block' : 'hidden target:block',
      )}
    >
      <div className="group/sectionhead mb-[var(--spacing-2)]">
        <Inline gap="2" align="center">
          <span
            className="size-3 shrink-0 rounded-full"
            style={{
              background: HOST_DOT[host.id] ?? 'var(--faint)',
            }}
            aria-hidden="true"
          />
          <h2 className="m-0 text-xl font-semibold tracking-tight">
            {host.heading}
          </h2>
          <a
            className={connectSectionAnchorClassName}
            href={`#${host.id}`}
            aria-label={isJa ? 'この節へのリンク' : 'Link to this section'}
          >
            <LinkIcon aria-hidden="true" size={15} />
          </a>
          <a
            className={cn(guideStepLinkClassName, 'ml-auto text-sm')}
            href="#connect-choice-heading"
          >
            {content.hostChoices.change}
          </a>
        </Inline>
      </div>
      {host.lead && (
        <p className="text-muted-foreground mb-[var(--spacing-4)]">
          {host.lead}
        </p>
      )}
      {host.note && (
        <div className={cn(guideCalloutClassName, 'mb-5')}>
          <span className={guideCalloutIconClassName} aria-hidden="true">
            <InfoIcon size={18} />
          </span>
          <p className={guideCalloutBodyClassName}>{host.note}</p>
        </div>
      )}
      {host.oneClick && (
        <div className="mt-[var(--spacing-2)] mb-[var(--spacing-5)]">
          <Stack gap="3" align="start">
            <p className="text-foreground m-0">{host.oneClick.lead}</p>
            <a
              className={connectOneClickCtaClassName}
              href={host.oneClick.href}
              // Web connector links (Claude) open in a new tab so the setup
              // guide stays put. App-scheme links (Cursor's cursor://) stay
              // in this tab — the OS handles them and a new tab would just be
              // left blank.
              {...(host.oneClick.href.startsWith('http')
                ? { target: '_blank', rel: 'noopener noreferrer' }
                : {})}
            >
              {host.oneClick.label}
              <ArrowUpRightIcon aria-hidden="true" size={16} />
            </a>
            <p className="text-muted-foreground m-0">{host.oneClick.dialog}</p>
            <p className="text-muted-foreground m-0">
              {host.oneClick.fallbackLead}
            </p>
          </Stack>
        </div>
      )}
      {host.stepsHeading && (
        <h3 className={connectStepGroupClassName}>{host.stepsHeading}</h3>
      )}
      <ol className={guideStepsClassName}>
        {host.steps.map((step, index) => (
          <li key={`${host.id}-${index}`}>
            <div className="min-w-0 pt-0.5">
              <StepText step={step} />
              {typeof step !== 'string' && step.substeps && (
                <ul className={guideStepSubstepsClassName}>
                  {step.substeps.map((substep) => (
                    <li key={substep}>{substep}</li>
                  ))}
                </ul>
              )}
              {host.codeBlock && host.codeBlockStep === index + 1 && (
                <div className={guideStepExtraClassName}>
                  <ConnectCodeBlock
                    code={host.codeBlock}
                    filename={host.codeBlockName ?? 'mcp.json'}
                    labels={content.codeCopyLabels}
                  />
                </div>
              )}
              {host.urlStep === index + 1 && (
                <div className={guideStepExtraClassName}>
                  <ConnectorUrlCopy
                    url={MCP_CONNECTOR_URL}
                    labels={content.copyLabels}
                  />
                </div>
              )}
              {host.geminiSetup?.step === index + 1 && (
                <div className="mt-[var(--spacing-3)]">
                  <GeminiConnectorSetup content={host.geminiSetup} />
                </div>
              )}
              {host.snippets?.reduce<React.ReactElement[]>(
                (acc, snippet, snippetIndex) => {
                  if (snippet.step === index + 1)
                    acc.push(
                      <div
                        key={snippetIndex}
                        className={guideStepExtraClassName}
                      >
                        <ConnectCodeBlock
                          code={snippet.code}
                          filename={snippet.name}
                          labels={content.commandCopyLabels}
                          plain
                        />
                      </div>,
                    )
                  return acc
                },
                [],
              )}
            </div>
          </li>
        ))}
      </ol>
      {host.followUp && (
        <div className="mt-[var(--spacing-6)]">
          <h3 className={connectStepGroupClassName}>{host.followUp.heading}</h3>
          {host.followUp.steps.length === 1 && host.followUp.steps[0] ? (
            <p className="m-0">
              <StepText step={host.followUp.steps[0]} />
            </p>
          ) : (
            <ol className={guideStepsClassName}>
              {host.followUp.steps.map((step, index) => (
                <li key={`${host.id}-follow-up-${index}`}>
                  <div className="min-w-0 pt-0.5">
                    <StepText step={step} />
                    {host.followUp?.command?.step === index + 1 && (
                      <div className={guideStepExtraClassName}>
                        <ConnectCodeBlock
                          code={host.followUp.command.code}
                          filename={host.followUp.command.name}
                          labels={content.commandCopyLabels}
                          plain
                        />
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      {host.codeBlock && !host.codeBlockStep && (
        <div className={guideStepExtraClassName}>
          <ConnectCodeBlock
            code={host.codeBlock}
            filename={host.codeBlockName ?? 'mcp.json'}
            labels={content.codeCopyLabels}
          />
        </div>
      )}
    </section>
  )
}

function HostChoice({
  id,
  name,
  selected,
}: {
  id: string
  name: string
  selected: boolean
}) {
  return (
    <a
      href={`#${id}`}
      aria-current={selected ? 'true' : undefined}
      className={hostChoiceClassName}
    >
      {name}
    </a>
  )
}

export function ConnectPage({ locale }: { locale: Locale }) {
  const hash = useLocationHash()
  const content = connectContent(locale)
  const isJa = locale === 'ja'
  const { hostChoices } = content
  const chatHosts = content.hosts.filter(
    ({ id }) => id !== CONNECT_AI_AGENTS_ANCHOR,
  )
  const isSelected = (id: string) => hash === `#${id}`

  return (
    <>
      <PublicHeader />
      <GuideShell prose>
        <GuideMain>
          <header className={cn(guideHeroClassName, 'mb-8')}>
            <h1>{content.title}</h1>
            <p className={guideLeadClassName}>{content.intro}</p>
          </header>

          <nav aria-labelledby="connect-choice-heading">
            <h2
              id="connect-choice-heading"
              className={cn(
                guideChoiceHeadingClassName,
                'scroll-mt-scroll-anchor',
              )}
            >
              {hostChoices.heading}
            </h2>
            <Stack gap="4">
              <div>
                <p className={hostChoiceLabelClassName}>
                  {hostChoices.agents.label}
                </p>
                <HostChoice
                  id={CONNECT_AI_AGENTS_ANCHOR}
                  name={hostChoices.agents.name}
                  selected={isSelected(CONNECT_AI_AGENTS_ANCHOR)}
                />
              </div>
              <div>
                <p className={hostChoiceLabelClassName}>
                  {hostChoices.chat.label}
                </p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {chatHosts.map((host) => (
                    <HostChoice
                      key={host.id}
                      id={host.id}
                      name={host.heading}
                      selected={isSelected(host.id)}
                    />
                  ))}
                </div>
              </div>
            </Stack>
          </nav>

          {content.hosts.map((host) => (
            <ConnectHostSection
              key={host.id}
              host={host}
              selected={isSelected(host.id)}
              content={content}
              isJa={isJa}
            />
          ))}

          <section className={guideNotesSectionClassName} id="notes">
            <p className={cn(guideSubInlineLinksClassName, 'mb-8')}>
              {content.guideLead}{' '}
              <Link to={getShareWithAiPath(locale)}>
                {content.guideLinkLabel}
              </Link>
            </p>
            <h2 className={guideNotesTitleClassName}>{content.notesHeading}</h2>
            <div className="border-border border-t">
              {content.notes.map((note) => (
                <GuideDisclosure
                  key={note.label}
                  summary={
                    <h3 className="m-0 text-base font-semibold">
                      {note.label}
                    </h3>
                  }
                >
                  <p className="text-muted-foreground m-0">{note.body}</p>
                  {note.code && (
                    <div className={guideStepExtraClassName}>
                      <ConnectCodeBlock
                        code={note.code}
                        filename={note.codeName ?? 'Terminal'}
                        labels={content.commandCopyLabels}
                        plain
                      />
                    </div>
                  )}
                </GuideDisclosure>
              ))}
            </div>
            <div className="mt-8">
              <GuideFreshness
                kind="verified"
                locale={locale}
                {...content.guideFreshness}
              />
            </div>
          </section>
        </GuideMain>
      </GuideShell>
      <PublicFooter />
    </>
  )
}

export default function ConnectRoute({ loaderData }: Route.ComponentProps) {
  return <ConnectPage locale={loaderData.locale} />
}
