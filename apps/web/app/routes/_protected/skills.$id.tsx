import { CLI_INVOCATION } from '@artifactshare/contract'
import {
  CheckCircleIcon,
  FileTextIcon,
  TerminalIcon,
} from '@phosphor-icons/react'
import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Route } from './+types/skills.$id'
import {
  AppPageHeader,
  AppPageHeaderActions,
  AppPageHeaderMain,
  AppPageHeaderTitle,
  AppPageHeaderTitleRow,
} from '~/components/app/app-page-header'
import { ArtifactLink } from '~/components/app/artifact-link'
import { AppSectionHeader } from '~/components/app/app-section-header'
import { CopyableCodeBlock } from '~/components/app/copyable-code-block'
import { OfficialSkillBadge } from '~/components/app/official-skill-badge'
import {
  focusReturnTargetClassName,
  listMainClassName,
} from '~/components/app/page-shell-styles'
import { useRelativeTime } from '~/components/app/render-clock'
import { Stack } from '~/components/layout/stack'
import { Alert, AlertTitle } from '@artifactshare/ui/alert'
import { Badge } from '@artifactshare/ui/badge'
import { Button } from '@artifactshare/ui/button'
import { ArtifactRowSurface } from '~/components/app/page-transition'
import { useReturnFocus } from '~/hooks/use-return-focus'
import { useT } from '~/hooks/use-t'
import { catalogPageTitle, pageTitle } from '~/lib/page-title'
import { saveDefaultSkill } from '~/lib/skill-default'
import type { SkillPosted, SkillSourceName } from '~/lib/skill-source-form'
import {
  shownSkillDescription,
  shownSkillTitle,
  skillStarter,
} from '~/lib/skill-starters'
import type { SkillAskPlace } from '~/services/skill/skill-catalog.server'
import {
  DefaultControl,
  DefaultRow,
  SourceSection,
} from './+components/skill-settings'
import {
  AskRow,
  OfficialSampleLink,
  skillFileHref,
  skillLinkClassName,
  SkillsBreadcrumb,
  useSkillUpdatedText,
} from './+components/skill-catalog'
import { SkillCopyAction, SkillOrigin } from './+components/skill-copy'
import {
  SkillAudienceControl,
  SkillManageMenu,
} from './+components/skill-manage'
import { SkillMaintainersBody } from './+components/skill-maintainers'
import { SkillVersionsSection } from './+components/skill-versions'
import { sourceText } from './+components/skill-publish-outcome'
import {
  loadSkillDetailPage,
  type SkillDetailPageData,
} from './+lib/skills.server'

export function loader({ context, params, request }: Route.LoaderArgs) {
  return loadSkillDetailPage(context, params.id, request)
}

export function meta({ loaderData, matches }: Route.MetaArgs) {
  const skill = loaderData?.skill
  if (!skill) return []
  return skill.official
    ? catalogPageTitle(matches, skillStarter(skill.official).title)
    : pageTitle(skill.title)
}

const sectionClassName = 'flex flex-col gap-3'
const mutedTextClassName = 'text-muted-foreground m-0 text-sm text-pretty'

export default function SkillDetailPage({ loaderData }: Route.ComponentProps) {
  const { t } = useT()
  const { skill, page } = loaderData
  const title = shownSkillTitle(t, skill)
  const rename =
    page.ownerSettings && !skill.official ? page.ownerSettings.stored : null

  return (
    <main className={listMainClassName}>
      <SkillsBreadcrumb current={title} />

      <AppPageHeader>
        <AppPageHeaderMain>
          <AppPageHeaderTitleRow>
            <AppPageHeaderTitle>{title}</AppPageHeaderTitle>
            {skill.official ? <OfficialSkillBadge /> : null}
          </AppPageHeaderTitleRow>
          <p className="text-muted-foreground mt-1 max-w-(--spacing-guide-shell-prose-max) text-sm text-pretty">
            {shownSkillDescription(t, skill)}
          </p>
          {skill.official ? (
            <div className="mt-1 flex">
              <OfficialSampleLink starter={skill.official} />
            </div>
          ) : null}
          <SkillMeta data={loaderData} />
        </AppPageHeaderMain>
        {page.canCopy || rename || page.canDelete ? (
          <AppPageHeaderActions>
            {page.canCopy ? (
              <SkillCopyAction
                skillId={skill.id}
                title={title}
                name={skill.name}
                version={skill.version}
              />
            ) : null}
            <SkillManageMenu
              skillId={skill.id}
              name={skill.name}
              title={title}
              rename={rename}
              canDelete={page.canDelete}
            />
          </AppPageHeaderActions>
        ) : null}
      </AppPageHeader>

      <Stack gap="8">
        {loaderData.posted ? (
          <PostedNotice
            posted={loaderData.posted}
            name={skill.name}
            version={skill.version}
            source={page.source?.name ?? null}
          />
        ) : null}
        <div className="stack:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] grid grid-cols-1 items-start gap-10">
          <div className="stack:col-start-1 stack:row-start-1">
            <AsksSection title={title} asks={loaderData.asks} />
          </div>
          <SkillSettingsAside data={loaderData} />
          <Stack gap="10" className="stack:col-start-1 stack:row-start-2">
            {loaderData.made.length > 0 ? (
              <MadeSection data={loaderData} />
            ) : null}
            <InstructionsSection data={loaderData} />
            <SkillVersionsSection
              skillId={skill.id}
              versions={page.versions}
              canRestore={page.canChangeSource}
              follows={page.source?.follows ?? false}
            />
            {loaderData.made.length === 0 ? (
              <MadeSection data={loaderData} />
            ) : null}
          </Stack>
        </div>
      </Stack>
    </main>
  )
}

function SkillSettingsAside({ data }: { data: SkillDetailPageData }) {
  const { t } = useT()
  const { skill, page } = data
  return (
    <Stack
      gap="8"
      className="stack:col-start-2 stack:row-span-2 stack:row-start-1"
      asChild
    >
      <aside aria-label={t('skills.detail.settings')}>
        <section
          aria-labelledby="skill-defaults-title"
          className={sectionClassName}
        >
          <SideHeading id="skill-defaults-title">
            {t('skills.detail.defaults.title')}
          </SideHeading>
          <dl className="m-0 flex flex-col gap-4">
            <DefaultRow label={t('skill.panel.mine')}>
              <DefaultControl
                isDefault={page.myDefault}
                canChange
                save={(on) =>
                  saveDefaultSkill({
                    projectId: null,
                    skillId: on ? skill.id : null,
                  })
                }
                labels={{
                  status: 'skill.panel.myDefault',
                  notDefault: 'skill.panel.notMyDefault',
                  set: 'skill.panel.useAsMine',
                  clear: 'skill.panel.clearMine',
                  setDone: 'skill.panel.mineSet',
                  clearDone: 'skill.panel.mineCleared',
                }}
              />
            </DefaultRow>
            {page.workspaceDefault ? (
              <DefaultRow label={t('skill.panel.workspace')}>
                <DefaultControl
                  isDefault={page.workspaceDefault.isDefault}
                  canChange={page.workspaceDefault.canChange}
                  save={(on) =>
                    saveDefaultSkill({
                      projectId: null,
                      workspace: true,
                      skillId: on ? skill.id : null,
                    })
                  }
                  labels={{
                    status: 'skill.panel.workspaceDefault',
                    notDefault: 'skill.panel.notWorkspaceDefault',
                    set: 'skill.panel.useForWorkspace',
                    clear: 'skill.panel.clearWorkspace',
                    setDone: 'skill.panel.workspaceSet',
                    clearDone: 'skill.panel.workspaceCleared',
                  }}
                />
              </DefaultRow>
            ) : null}
            <DefaultRow label={t('skill.panel.defaultFor')}>
              {page.defaultFor.length > 0 ? (
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {page.defaultFor.map((project) => (
                    <li key={project.id} className="min-w-0 truncate">
                      <Link
                        to={`/projects/${project.id}`}
                        className={`${skillLinkClassName} text-sm`}
                      >
                        {project.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={mutedTextClassName}>
                  {t('skill.panel.defaultForNone')}
                </p>
              )}
            </DefaultRow>
          </dl>
        </section>

        {page.source ? (
          <SourceSection
            skillId={skill.id}
            source={page.source}
            canChange={page.canChangeSource}
          />
        ) : null}

        <section
          aria-labelledby="skill-audience-title"
          className={sectionClassName}
        >
          <SideHeading id="skill-audience-title">
            {t('skills.detail.audience.title')}
          </SideHeading>
          <SkillAudienceControl
            skillId={skill.id}
            audience={skill.audience}
            visibility={skill.visibility}
            settings={page.ownerSettings}
          />
        </section>

        {page.maintainers ? (
          <section
            aria-labelledby="skill-maintainers-title"
            className={sectionClassName}
          >
            <SideHeading id="skill-maintainers-title">
              {t('skills.detail.maintainers.title')}
            </SideHeading>
            <SkillMaintainersBody
              skillId={skill.id}
              mine={skill.mine}
              followsSource={page.source !== null}
              people={page.maintainers}
            />
          </section>
        ) : null}

        <details className="border-divider group border-t pt-4">
          <summary className="text-foreground cursor-pointer text-sm font-medium">
            {t('skills.detail.dev.title')}
          </summary>
          <div className="mt-3">
            <Stack gap="2">
              {skill.name !== skill.title ? (
                <code className="text-foreground font-mono text-xs">
                  {skill.name}
                </code>
              ) : null}
              <p className="text-muted-foreground m-0 text-xs leading-5 text-pretty">
                {t('skills.detail.dev.body')}
              </p>
              <CopyableCodeBlock
                code={`${CLI_INVOCATION} skill show ${skill.name}`}
                name="shell"
                compact
                wrap
                labels={{
                  copy: t('skills.copy.copy'),
                  copied: t('skills.copy.copied'),
                  failed: t('skills.copy.failed'),
                }}
              />
            </Stack>
          </div>
        </details>
      </aside>
    </Stack>
  )
}

function SkillMeta({ data }: { data: SkillDetailPageData }) {
  const { t, tPlural } = useT()
  const updatedText = useSkillUpdatedText()
  const { skill, page } = data
  const metaItems = (
    [
      [
        'owner',
        skill.official
          ? t('skills.detail.providedBy')
          : skill.mine
            ? t('skills.detail.ownerBy', { name: t('skills.postedByMe') })
            : skill.ownerName === null
              ? null
              : t('skills.detail.ownerBy', { name: skill.ownerName }),
      ],
      [
        'follows',
        skill.official && page.source?.follows
          ? t('skills.detail.followsOfficial')
          : null,
      ],
      ['updated', updatedText(skill.version, skill.updatedAt)],
      [
        'users',
        skill.recentUserCount > 0
          ? tPlural('skills.detail.users', skill.recentUserCount)
          : null,
      ],
      [
        'origin',
        page.copiedFrom ? <SkillOrigin origin={page.copiedFrom} /> : null,
      ],
      ['scripts', skill.hasScripts ? t('skills.scripts') : null],
    ] satisfies [string, ReactNode][]
  ).filter(([, item]) => item)
  return (
    <p className="text-muted-foreground mt-2 text-xs text-pretty">
      {metaItems.map(([key, item], index) => (
        <Fragment key={key}>
          {index > 0 ? ' · ' : null}
          {item}
        </Fragment>
      ))}
    </p>
  )
}

function focusOnMount(node: HTMLElement | null) {
  node?.focus()
}

function PostedNotice({
  posted,
  name,
  version,
  source,
}: {
  posted: SkillPosted
  name: string
  version: number
  source: SkillSourceName | null
}) {
  const { t } = useT()
  const text =
    posted.kind === 'created'
      ? t('skills.detail.posted.created', { name })
      : posted.kind === 'version'
        ? t('skills.detail.posted.version', { name, n: String(posted.number) })
        : posted.kind === 'source' && source
          ? t('skills.detail.posted.source', {
              name,
              source: sourceText(t, source),
              n: String(version),
            })
          : t('skills.detail.posted.same', { name })
  return (
    <Alert
      ref={focusOnMount}
      role="status"
      tabIndex={-1}
      className={focusReturnTargetClassName}
    >
      <CheckCircleIcon aria-hidden="true" className="text-success" />
      <AlertTitle className="text-pretty wrap-break-word">{text}</AlertTitle>
    </Alert>
  )
}

function SideHeading({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="text-foreground m-0 text-sm font-semibold">
      {children}
    </h2>
  )
}

function askText(
  place: SkillAskPlace,
  title: string,
  t: ReturnType<typeof useT>['t'],
): { prompt: string; when: string | null } {
  switch (place.kind) {
    case 'named':
      return {
        prompt: t('skills.detail.ask.named.prompt', { title }),
        when: null,
      }
    case 'project':
      return {
        prompt: t('skills.detail.ask.plain.prompt'),
        when: t('skills.detail.ask.project.when', {
          name: place.project.name,
        }),
      }
    case 'fallback':
      return {
        prompt: t('skills.detail.ask.plain.prompt'),
        when: t('skills.detail.ask.fallback.when'),
      }
  }
}

function AsksSection({
  title,
  asks,
}: {
  title: string
  asks: SkillAskPlace[]
}) {
  const { t } = useT()
  return (
    <section aria-labelledby="skill-asks-title" className={sectionClassName}>
      <AppSectionHeader
        titleId="skill-asks-title"
        title={t('skills.detail.asks.title')}
        className="mb-0"
      />
      <ul className="border-border m-0 list-none rounded-[var(--r-lg)] border p-0">
        {asks.map((place) => {
          const text = askText(place, title, t)
          return (
            <AskRow
              key={place.kind === 'project' ? place.project.id : place.kind}
              prompt={text.prompt}
              when={text.when}
            />
          )
        })}
      </ul>
    </section>
  )
}

function MadeRow({
  file,
  currentVersion,
}: {
  file: SkillDetailPageData['made'][number]
  currentVersion: number
}) {
  const { t, locale } = useT()
  const formatRelative = useRelativeTime()
  const linkRef = useReturnFocus(file.id)
  return (
    <ArtifactRowSurface artifactId={file.id}>
      <li className="border-divider flex flex-col gap-0.5 border-b px-1 py-3">
        <ArtifactLink
          ref={linkRef}
          artifactId={file.id}
          className="text-foreground focus-visible:outline-ring text-sm font-medium [overflow-wrap:anywhere] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {file.title}
        </ArtifactLink>
        <span className="text-muted-foreground text-xs">
          {[
            file.skillVersion !== currentVersion
              ? t('skills.detail.made.version', {
                  n: String(file.skillVersion),
                })
              : null,
            file.madeBy,
            formatRelative(file.madeAt, locale),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </li>
    </ArtifactRowSurface>
  )
}

function MadeSection({ data }: { data: SkillDetailPageData }) {
  const { t } = useT()
  const { skill, made } = data
  return (
    <section aria-labelledby="skill-made-title" className={sectionClassName}>
      <AppSectionHeader
        titleId="skill-made-title"
        title={t('skills.detail.made.title')}
        count={String(skill.madeCount)}
        className="mb-0"
      />
      {made.length === 0 ? (
        <p className={mutedTextClassName}>{t('skills.detail.made.empty')}</p>
      ) : (
        <ul className="border-divider m-0 list-none border-t p-0">
          {made.map((file) => (
            <MadeRow key={file.id} file={file} currentVersion={skill.version} />
          ))}
        </ul>
      )}
    </section>
  )
}

const SKILL_MD_PREVIEW_LINES = 12

function InstructionsSection({ data }: { data: SkillDetailPageData }) {
  const { t } = useT()
  const { skill, skillMd, page } = data
  const scripts = page.files.filter((file) => file.script).length
  const long =
    skillMd !== null &&
    (skillMd.truncated ||
      skillMd.text.split('\n').length > SKILL_MD_PREVIEW_LINES)
  return (
    <section aria-labelledby="skill-md-title" className={sectionClassName}>
      <AppSectionHeader
        titleId="skill-md-title"
        title={t('skills.detail.skillMd.title')}
        className="mb-0"
      />
      {skillMd ? (
        <div className="border-border bg-muted flex flex-col gap-3 rounded-[var(--r-lg)] border px-4 py-3">
          <pre
            className={`text-foreground m-0 font-mono text-xs leading-(--lh-loose) [overflow-wrap:anywhere] whitespace-pre-wrap ${long ? 'max-h-60 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]' : ''}`}
          >
            {skillMd.text}
          </pre>
          <div>
            <Button asChild variant="outline" size="sm">
              <Link to={skillFileHref(skill.id, 'SKILL.md')}>
                <FileTextIcon weight="bold" aria-hidden="true" />
                {t('skills.detail.openSkillMd')}
              </Link>
            </Button>
          </div>
        </div>
      ) : null}
      <details className="group">
        <summary className="text-muted-foreground hover:text-foreground focus-visible:outline-ring cursor-pointer text-sm focus-visible:outline-2 focus-visible:outline-offset-2">
          {scripts > 0
            ? t('skill.panel.filesWithScripts', {
                n: String(page.files.length),
                scripts: String(scripts),
              })
            : t('skill.panel.filesCount', { n: String(page.files.length) })}
        </summary>
        <ul className="border-divider mt-2 mb-0 list-none rounded-[var(--r-md)] border p-0">
          {page.files.map((file) => (
            <li
              key={file.path}
              className="border-divider flex min-h-9 min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-3 py-1.5 last:border-b-0"
            >
              <Link
                to={skillFileHref(skill.id, file.path)}
                className={`${skillLinkClassName} min-w-0 font-mono text-xs wrap-break-word`}
              >
                {file.path.replace(/^\//u, '')}
              </Link>
              {file.script ? (
                <Badge variant="muted">
                  <TerminalIcon weight="bold" aria-hidden="true" />
                  {t('skill.panel.script')}
                </Badge>
              ) : null}
            </li>
          ))}
        </ul>
      </details>
    </section>
  )
}
