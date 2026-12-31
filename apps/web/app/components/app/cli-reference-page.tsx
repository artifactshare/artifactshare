import { PublicHeader } from '~/components/app/public-header'
import { Fragment, type ReactNode } from 'react'
import { WrappableCodeText } from './wrappable-code-text'
import { Link } from 'react-router'
import { CopyableCodeBlock } from './copyable-code-block'
import { GuideLanguageSwitcher } from './guide-language-switcher'
import { GuideDisclosure } from './guide-disclosure'
import { GuideFreshness } from './guide-freshness'
import { GuideRail, GuideTocMobile } from './guide-toc'
import { GuideMain, GuideProse, GuideShell } from './guide-shell'
import {
  guideHeroClassName,
  guideLeadClassName,
  guideSectionClassName,
  guideSectionFollowClassName,
  guideStepLinkClassName,
  guideSubClassName,
} from './guide-styles'
import { Stack } from '~/components/layout/stack'
import {
  API_TOKEN_NOTICE_PERIOD_DAYS,
  API_TOKEN_UNUSED_EXPIRY_DAYS,
} from '~/lib/api-token-expiry'
import { withLang } from '~/lib/connect-link'
import {
  CLI_REFERENCE_SECTION_IDS,
  CLI_REFERENCE_ENTRY_POINT,
  cliReferenceCommandGroups,
  cliReferenceUsage,
  cliReferenceOptionHelp,
  cliReferenceContent,
} from '~/lib/cli-reference-content'
import type { Locale } from '~/i18n/messages'
import surface from '~/lib/cli-reference-surface.generated.json'

const usageClassName =
  'bg-muted block min-w-0 rounded-[var(--r-sm)] p-[var(--spacing-2)] text-sm [overflow-wrap:anywhere] whitespace-pre-wrap'

const surfaceByPath = new Map(
  surface.commands.map((command) => [command.path, command]),
)

function OptionList({ options }: { options: readonly string[] }) {
  return options.map((option, index) => (
    <Fragment key={option}>
      {index > 0 && ' · '}
      <span className="whitespace-nowrap">{option}</span>
    </Fragment>
  ))
}

function SectionBody({ text }: { text: string }) {
  return text.split(/(--[\w-]+)/g).map((part, index, parts) =>
    index % 2 === 1 ? (
      <span
        key={parts.slice(0, index + 1).join('')}
        className="whitespace-nowrap"
      >
        {part}
      </span>
    ) : (
      part
    ),
  )
}

function splitRole(role: string): [summary: string, detail: string] {
  const end = /。|\. (?=[A-Z])/.exec(role)
  if (!end) return [role, '']
  const at = end.index + 1
  return [role.slice(0, at), role.slice(at).trimStart()]
}

function CommandLabel({ children }: { children: ReactNode }) {
  return (
    <p className="text-foreground mt-[var(--spacing-3)] mb-1 text-sm font-semibold">
      {children}
    </p>
  )
}

function SectionParagraphs({
  body,
  topics = [],
}: {
  body: string[]
  topics?: string[]
}) {
  const openCount = body.length - topics.length
  return (
    <>
      {body.slice(0, openCount).map((text) => (
        <p key={text} className="text-muted-foreground mt-4 mb-0 text-base">
          <SectionBody text={text} />
        </p>
      ))}
      {topics.length > 0 ? (
        <div className="border-border mt-6 border-t">
          {topics.map((topic, index) => (
            <GuideDisclosure
              key={topic}
              summary={<h3 className="m-0 text-base font-semibold">{topic}</h3>}
            >
              <p className={guideSubClassName}>
                <SectionBody text={body[openCount + index] ?? ''} />
              </p>
            </GuideDisclosure>
          ))}
        </div>
      ) : null}
    </>
  )
}

export function CliReferencePage({ locale }: { locale: Locale }) {
  const content = cliReferenceContent(locale)
  const commandGroups = cliReferenceCommandGroups(locale)
  const toc = CLI_REFERENCE_SECTION_IDS.map((id) => ({
    id,
    label: content.sections[id].title,
  }))
  return (
    <>
      <PublicHeader />
      <GuideShell>
        <GuideMain>
          <header className={guideHeroClassName}>
            <h1>{content.title}</h1>
            <GuideFreshness
              kind="cli"
              locale={locale}
              version={surface.package_version}
              generatedDate={surface.generated_date}
            />
            <p className={guideLeadClassName}>{content.intro}</p>
          </header>
          <GuideTocMobile items={toc} title={content.tocTitle} />
          {CLI_REFERENCE_SECTION_IDS.map((id) => {
            const section = content.sections[id]
            if (id === 'related') return null
            const sectionClassName =
              id === 'introduction'
                ? guideSectionClassName
                : guideSectionFollowClassName
            if (id === 'introduction')
              return (
                <section
                  key={id}
                  id={id}
                  data-toc-section
                  className={sectionClassName}
                  aria-labelledby={`${id}-heading`}
                >
                  <GuideProse className="[&_h2]:mt-0">
                    <h2 id={`${id}-heading`}>{section.title}</h2>
                  </GuideProse>
                  {content.quickStart.map(({ label, code }) => (
                    <CopyableCodeBlock
                      key={code}
                      wrap
                      code={code}
                      name={label}
                      labels={content.copyLabels}
                      className="mt-4 min-w-0"
                    />
                  ))}
                  <SectionParagraphs {...content.sections.introduction} />
                  <GuideProse className="mt-8">
                    <p>
                      <strong>{content.commandUsageLabel}</strong>
                    </p>
                    <code
                      className={`${usageClassName} [&&]:p-[var(--spacing-2)]`}
                    >
                      <WrappableCodeText
                        text={cliReferenceUsage(
                          CLI_REFERENCE_ENTRY_POINT.path,
                          CLI_REFERENCE_ENTRY_POINT.usage,
                        )}
                      />
                    </code>
                    <p>
                      <strong>{content.commandOptionsLabel}</strong>
                    </p>
                    <p data-cli-option-list>
                      <OptionList options={CLI_REFERENCE_ENTRY_POINT.options} />
                    </p>
                  </GuideProse>
                </section>
              )
            if (id === 'commands')
              return (
                <section
                  key={id}
                  id={id}
                  data-toc-section
                  className={sectionClassName}
                  aria-labelledby={`${id}-heading`}
                >
                  <GuideProse className="[&_h2]:mt-0">
                    <h2 id={`${id}-heading`}>{section.title}</h2>
                  </GuideProse>
                  <p className={guideSubClassName}>
                    <SectionBody text={content.sections.commands.body} />
                  </p>
                  <nav
                    aria-label={section.title}
                    className="mt-4 flex flex-wrap gap-x-5 gap-y-2"
                  >
                    {commandGroups.map((group) => (
                      <a
                        key={group.id}
                        href={`#commands-${group.id}`}
                        className={guideStepLinkClassName}
                      >
                        {group.title}
                      </a>
                    ))}
                  </nav>
                  {commandGroups.map((group) => (
                    <div
                      key={group.id}
                      id={`commands-${group.id}`}
                      className="scroll-mt-scroll-anchor mt-8"
                    >
                      <h3 className="border-border m-0 border-b pb-2 text-base font-semibold">
                        {group.title}
                      </h3>
                      {group.commands.map((command) => {
                        const surfaceCommand = surfaceByPath.get(command.path)
                        if (!surfaceCommand) return null
                        const [summary, detail] = splitRole(command.role)
                        return (
                          <GuideDisclosure
                            key={command.path}
                            id={`command-${command.path.replaceAll(' ', '-')}`}
                            summary={
                              <>
                                <h4 className="m-0 font-mono text-sm font-semibold break-all">
                                  {command.path}
                                </h4>
                                <span
                                  data-cli-role
                                  className="text-muted-foreground mt-1 block text-sm"
                                >
                                  <SectionBody text={summary} />
                                </span>
                              </>
                            }
                          >
                            {command.example && (
                              <CopyableCodeBlock
                                wrap
                                code={command.example}
                                name={content.commandExampleLabel}
                                labels={content.copyLabels}
                                className="min-w-0"
                              />
                            )}
                            <CommandLabel>
                              {content.commandUsageLabel}
                            </CommandLabel>
                            <code className={usageClassName}>
                              <WrappableCodeText
                                text={cliReferenceUsage(
                                  command.path,
                                  surfaceCommand.usage,
                                )}
                              />
                            </code>
                            <CommandLabel>
                              {content.commandOptionsLabel}
                            </CommandLabel>
                            <p
                              data-cli-option-list
                              className="text-muted-foreground m-0 text-sm break-words"
                            >
                              <OptionList options={surfaceCommand.options} />
                            </p>
                            {'option_help' in surfaceCommand &&
                              surfaceCommand.option_help?.map((help) => (
                                <p
                                  key={help}
                                  className="text-muted-foreground mt-[var(--spacing-2)] mb-0 text-sm break-words"
                                >
                                  <SectionBody
                                    text={cliReferenceOptionHelp(
                                      surfaceCommand.path,
                                      help,
                                      content.locale,
                                    )}
                                  />
                                </p>
                              ))}
                            {detail ? (
                              <p
                                data-cli-role-detail
                                className="text-muted-foreground mt-3 mb-0 text-sm"
                              >
                                <SectionBody text={detail} />
                              </p>
                            ) : null}
                          </GuideDisclosure>
                        )
                      })}
                    </div>
                  ))}
                </section>
              )
            return (
              <section
                key={id}
                id={id}
                data-toc-section
                className={sectionClassName}
                aria-labelledby={`${id}-heading`}
              >
                <GuideProse className="[&_h2]:mt-0">
                  <h2 id={`${id}-heading`}>{section.title}</h2>
                </GuideProse>
                <SectionParagraphs
                  body={
                    Array.isArray(section.body) ? section.body : [section.body]
                  }
                  topics={section.topics}
                />
              </section>
            )
          })}
          <Stack gap="12">
            <section
              className={guideSectionFollowClassName}
              aria-labelledby="token-guide-heading"
            >
              <GuideProse>
                <h2 id="token-guide-heading">
                  {locale === 'ja'
                    ? '非対話環境で使うAPIトークンを作成'
                    : 'Create an API token for non-interactive use'}
                </h2>
                <p>
                  {locale === 'ja'
                    ? `CIなど、ブラウザでログインできない環境でCLIを使う場合は、APIトークンを作成してください。${API_TOKEN_UNUSED_EXPIRY_DAYS}日間使われないトークンは自動で失効します。失効の${API_TOKEN_NOTICE_PERIOD_DAYS}日前にメールでお知らせします。`
                    : `If you use the CLI in CI or another environment without browser sign-in, create an API token. Tokens unused for ${API_TOKEN_UNUSED_EXPIRY_DAYS} days expire automatically. We email you ${API_TOKEN_NOTICE_PERIOD_DAYS} days before that.`}
                </p>
                <Link
                  to={withLang('/settings/tokens', locale)}
                  className="text-link underline"
                >
                  {locale === 'ja'
                    ? 'APIトークンを作成'
                    : 'Create an API token'}
                </Link>
              </GuideProse>
            </section>
            <section
              id="related"
              data-toc-section
              className={guideSectionFollowClassName}
              aria-labelledby="related-heading"
            >
              <GuideProse>
                <h2 id="related-heading">{content.sections.related.title}</h2>
                <p>
                  <SectionBody text={content.sections.related.body} />
                </p>
                <nav aria-label={content.sections.related.title}>
                  <ul>
                    <li>
                      <Link
                        to={withLang(content.links.shareWithAi.href, locale)}
                      >
                        {content.links.shareWithAi.label}
                      </Link>
                    </li>
                    <li>
                      <Link to={withLang(content.links.connect.href, locale)}>
                        {content.links.connect.label}
                      </Link>
                    </li>
                    <li>
                      <Link to={withLang(content.links.updates.href, locale)}>
                        {content.links.updates.label}
                      </Link>
                    </li>
                    <li>
                      <a href={content.links.npm.href}>
                        {content.links.npm.label}
                      </a>
                    </li>
                  </ul>
                </nav>
              </GuideProse>
            </section>
            <GuideLanguageSwitcher
              locale={locale}
              hrefFor={(next) => withLang('/guides/cli', next)}
            />
          </Stack>
        </GuideMain>
        <GuideRail items={toc} title={content.tocTitle} />
      </GuideShell>
    </>
  )
}
