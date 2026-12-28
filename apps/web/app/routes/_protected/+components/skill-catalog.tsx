import { CLI_INVOCATION } from '@artifactshare/contract'
import {
  ArrowDownIcon,
  CheckIcon,
  CopyIcon,
  ArrowRightIcon,
  ArrowSquareOutIcon,
  BuildingIcon,
  LockIcon,
  StackIcon,
  UserIcon,
  UsersIcon,
  type Icon as PhosphorIcon,
} from '@phosphor-icons/react'
import { Link } from 'react-router'
import { CopyableCodeBlock } from '~/components/app/copyable-code-block'
import { OfficialSkillBadge } from '~/components/app/official-skill-badge'
import { PageBreadcrumb } from '~/components/app/page-breadcrumb'
import { Stack } from '~/components/layout/stack'
import { Badge } from '~/components/ui/badge'
import {
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '~/components/ui/breadcrumb'
import { Button } from '~/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { useRelativeTime } from '~/components/app/render-clock'
import { useCopyState } from '~/hooks/use-copy-state'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { relativeNow } from '~/lib/datetime'
import { shownSkillTitle, type SkillStarterId } from '~/lib/skill-starters'
import { cn } from '~/lib/utils'
import { withLang } from '~/lib/connect-link'
import { showcaseUrl } from '../+lib/skill-starters'
import type {
  SkillAudience,
  SkillCatalogEntry,
  SkillDefaultPlace,
} from '~/services/skill/skill-catalog.server'
import type { SkillDefaultChain } from '~/services/skill/skill-default-chain.server'

const SKILL_PUBLISH_COMMAND = `${CLI_INVOCATION} skill publish <folder>`

export const skillLinkClassName =
  'text-link underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

function audienceView(
  audience: SkillAudience,
  t: ReturnType<typeof useT>['t'],
): { icon: PhosphorIcon; label: string } {
  switch (audience.kind) {
    case 'workspace':
      return { icon: BuildingIcon, label: t('skills.audience.workspace') }
    case 'project':
      return {
        icon: StackIcon,
        label: audience.project
          ? t('skills.audience.project', { name: audience.project.name })
          : t('skills.audience.projectHidden'),
      }
    case 'people':
      return { icon: UsersIcon, label: t('skills.audience.people') }
    case 'only_owner':
      return {
        icon: LockIcon,
        label: t(
          audience.mine
            ? 'skills.audience.onlyMe'
            : 'skills.audience.onlyOwner',
        ),
      }
  }
}

export function useSkillUpdatedText() {
  const { t, locale } = useT()
  const formatRelative = useRelativeTime()
  return (version: number, updatedAt: string) => {
    const time = formatRelative(updatedAt, locale)
    return time === relativeNow(locale)
      ? t('skills.detail.updatedJustNow', { n: String(version) })
      : t('skills.detail.updated', { n: String(version), time })
  }
}

export function SkillOwner({
  skill,
}: {
  skill: Pick<SkillCatalogEntry, 'mine' | 'ownerName'>
}) {
  const { t } = useT()
  if (!skill.mine && !skill.ownerName) return null
  return (
    <span className="text-muted-foreground text-xs">
      {skill.mine
        ? t('skills.postedByMe')
        : t('skills.postedBy', { name: skill.ownerName ?? '' })}
    </span>
  )
}

export function SkillAudienceLabel({ audience }: { audience: SkillAudience }) {
  const { t } = useT()
  const { icon: Icon, label } = audienceView(audience, t)
  return (
    <span className="text-foreground inline-flex min-w-0 items-start gap-1.5 text-sm">
      <Icon
        size={16}
        weight="bold"
        aria-hidden="true"
        className="text-muted-foreground mt-0.5 shrink-0"
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
    </span>
  )
}

function defaultView(
  place: SkillDefaultPlace,
  t: ReturnType<typeof useT>['t'],
): { icon: PhosphorIcon; label: string } {
  switch (place.kind) {
    case 'workspace':
      return { icon: BuildingIcon, label: t('skills.default.workspace') }
    case 'user':
      return { icon: UserIcon, label: t('skills.default.user') }
    case 'project':
      return {
        icon: StackIcon,
        label: t('skills.default.project', { name: place.project.name }),
      }
  }
}

export function SkillDefaultBadges({
  defaults,
}: {
  defaults: SkillDefaultPlace[]
}) {
  const { t } = useT()
  if (defaults.length === 0) return null
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {defaults.map((place) => {
        const { icon: Icon, label } = defaultView(place, t)
        return (
          <li
            key={place.kind === 'project' ? place.project.id : place.kind}
            className="min-w-0"
          >
            <Badge
              variant={place.kind === 'user' ? 'info' : 'muted'}
              className="h-auto max-w-full py-0.5 whitespace-normal"
            >
              <Icon weight="bold" aria-hidden="true" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
            </Badge>
          </li>
        )
      })}
    </ul>
  )
}

type ChainStep = {
  key: 'project' | 'user' | 'workspace'
  icon: PhosphorIcon
  label: TKey
  value: string
  official: boolean
  applies: boolean
}

export function SkillDefaultChainBand({ chain }: { chain: SkillDefaultChain }) {
  const { t } = useT()
  const steps: ChainStep[] = [
    {
      key: 'project',
      icon: StackIcon,
      label: 'skills.chain.project',
      value: t('skills.chain.projectValue'),
      official: false,
      applies: false,
    },
    {
      key: 'user',
      icon: UserIcon,
      label: 'skills.chain.user',
      value: chain.user
        ? shownSkillTitle(t, chain.user)
        : t('skills.chain.none'),
      official: Boolean(chain.user?.official),
      applies: chain.effective === 'user',
    },
    {
      key: 'workspace',
      icon: BuildingIcon,
      label: 'skills.chain.workspace',
      value: chain.workspace
        ? shownSkillTitle(t, chain.workspace)
        : t('skills.chain.none'),
      official: Boolean(chain.workspace?.official),
      applies: chain.effective === 'workspace',
    },
  ]
  return (
    <div className="border-border bg-card mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--r-lg)] border px-4 py-3">
      <ol
        aria-label={t('skills.chain.label')}
        className="max-stack:flex-col max-stack:items-start m-0 flex list-none flex-wrap items-center gap-2 p-0"
      >
        {steps.map((step, index) => {
          const Icon = step.icon
          return (
            <li
              key={step.key}
              className="max-stack:flex-col max-stack:items-start flex items-center gap-2"
            >
              {index > 0 ? (
                <>
                  <ArrowRightIcon
                    size={14}
                    weight="bold"
                    aria-hidden="true"
                    className="text-faint max-stack:hidden"
                  />
                  <ArrowDownIcon
                    size={14}
                    weight="bold"
                    aria-hidden="true"
                    className="text-faint stack:hidden ml-3"
                  />
                </>
              ) : null}
              <span
                aria-current={step.applies ? 'true' : undefined}
                className={cn(
                  'inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-sm',
                  step.key === 'project'
                    ? 'border-border text-muted-foreground border-dashed'
                    : 'border-border text-muted-foreground',
                  step.applies &&
                    'border-link bg-link-soft text-foreground font-medium',
                )}
              >
                <Icon
                  size={14}
                  weight={step.applies ? 'fill' : 'bold'}
                  aria-hidden="true"
                  className="shrink-0"
                />
                <span className="shrink-0">{t(step.label)}</span>
                <strong
                  className={cn(
                    'min-w-0 font-semibold [overflow-wrap:anywhere]',
                    step.applies ? 'text-link' : 'text-foreground',
                  )}
                >
                  {step.value}
                </strong>
                {step.official ? <OfficialSkillBadge /> : null}
                {step.applies ? (
                  <span className="sr-only">
                    {` (${t('skills.chain.applies')})`}
                  </span>
                ) : null}
              </span>
            </li>
          )
        })}
      </ol>
      <Link to="/settings/skills" className={`${skillLinkClassName} text-sm`}>
        {t('skills.chain.change')}
      </Link>
    </div>
  )
}

function SkillPublishCommand() {
  const { t } = useT()
  return (
    <CopyableCodeBlock
      code={SKILL_PUBLISH_COMMAND}
      name="shell"
      compact
      wrap
      labels={{
        copy: t('skills.copy.copy'),
        copied: t('skills.copy.copied'),
        failed: t('skills.copy.failed'),
      }}
    />
  )
}

const COMPARE_ROWS = [
  'skills.about.compare.decides',
  'skills.about.compare.reader',
  'skills.about.compare.contents',
] as const

const STEPS = [
  ['1', 'skills.about.step1.title', 'skills.about.step1.body'],
  ['2', 'skills.about.step2.title', 'skills.about.step2.body'],
  ['3', 'skills.about.step3.title', 'skills.about.step3.body'],
] as const

const EXAMPLES = [
  ['skills.about.example.minutes.title', 'skills.about.example.minutes.body'],
  ['skills.about.example.report.title', 'skills.about.example.report.body'],
  ['skills.about.example.glossary.title', 'skills.about.example.glossary.body'],
] as const

export function SkillExplainer() {
  const { t, locale } = useT()
  const sectionTitle = 'text-foreground m-0 text-base font-semibold'
  return (
    <Stack gap="8">
      <div className="stack:grid-cols-2 grid grid-cols-1 items-start gap-8">
        <Stack gap="4" asChild>
          <section aria-labelledby="skills-steps-title">
            <h2 id="skills-steps-title" className={sectionTitle}>
              {t('skills.about.steps.title')}
            </h2>
            <ol className="m-0 flex list-none flex-col gap-4 p-0">
              {STEPS.map(([number, title, body]) => (
                <li key={number} className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className="bg-muted text-foreground grid size-7 shrink-0 place-items-center rounded-full text-sm font-medium"
                  >
                    {number}
                  </span>
                  <Stack gap="1" className="min-w-0 flex-1">
                    <strong className="text-foreground text-sm font-semibold">
                      {t(title)}
                    </strong>
                    <p className="text-muted-foreground m-0 text-sm text-pretty">
                      {t(body)}
                    </p>
                    {number === '1' ? (
                      <Link
                        to={withLang('/connect', locale)}
                        className={cn(skillLinkClassName, 'self-start text-sm')}
                      >
                        {t('home.ai.allSteps')}
                      </Link>
                    ) : null}
                  </Stack>
                </li>
              ))}
            </ol>
            <Stack gap="2">
              <h3 className="text-foreground m-0 text-sm font-semibold">
                {t('skills.about.own.title')}
              </h3>
              <p className="text-muted-foreground m-0 text-sm text-pretty">
                {t('skills.about.own.body')}
              </p>
              <SkillPublishCommand />
            </Stack>
          </section>
        </Stack>
        <Stack gap="3" asChild>
          <section aria-labelledby="skills-compare-title">
            <h2 id="skills-compare-title" className={sectionTitle}>
              {t('skills.about.compare.title')}
            </h2>
            <div className="border-border overflow-hidden rounded-[var(--r-lg)] border">
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-1/4">
                      <span className="sr-only">
                        {t('skills.about.compare.aspect')}
                      </span>
                    </TableHead>
                    <TableHead className="w-1/3 whitespace-normal">
                      {t('skills.about.compare.designSystem')}
                    </TableHead>
                    <TableHead className="whitespace-normal">
                      {t('skills.about.compare.skill')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {COMPARE_ROWS.map((row) => (
                    <TableRow key={row}>
                      <TableHead
                        scope="row"
                        className="text-muted-foreground h-auto p-2 align-top font-normal whitespace-normal"
                      >
                        {t(row)}
                      </TableHead>
                      <TableCell className="align-top whitespace-normal">
                        {t(`${row}.designSystem`)}
                      </TableCell>
                      <TableCell className="align-top whitespace-normal">
                        {t(`${row}.skill`)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>
        </Stack>
      </div>
      <Stack gap="3" asChild>
        <section aria-labelledby="skills-examples-title">
          <h2 id="skills-examples-title" className={sectionTitle}>
            {t('skills.about.examples.title')}
          </h2>
          <p className="text-muted-foreground m-0 text-sm text-pretty">
            {t('skills.about.examples.body')}
          </p>
          <ul className="border-divider m-0 list-none border-t p-0">
            {EXAMPLES.map(([title, body]) => (
              <li
                key={title}
                className="border-divider flex flex-col gap-0.5 border-b px-1 py-3"
              >
                <strong className="text-foreground text-sm font-semibold">
                  {t(title)}
                </strong>
                <span className="text-muted-foreground text-sm">{t(body)}</span>
              </li>
            ))}
          </ul>
        </section>
      </Stack>
    </Stack>
  )
}

export function SkillsAboutLink() {
  const { t } = useT()
  return (
    <Link to="/skills/about" viewTransition className={skillLinkClassName}>
      {t('skills.aboutLink')}
    </Link>
  )
}

export function AskRow({
  prompt,
  when,
}: {
  prompt: string
  when: string | null
}) {
  const { t } = useT()
  const { state, copy } = useCopyState(prompt)
  const label =
    state === 'copied'
      ? t('skills.copy.copied')
      : state === 'failed'
        ? t('skills.copy.failed')
        : t('skills.detail.ask.copy')
  return (
    <li className="border-divider flex items-start justify-between gap-3 border-b px-4 py-3 last:border-b-0">
      <Stack gap="1" className="min-w-0">
        <q className="text-foreground text-sm font-medium [overflow-wrap:anywhere]">
          {prompt}
        </q>
        {when ? (
          <span className="text-muted-foreground text-xs leading-5 text-pretty">
            {when}
          </span>
        ) : null}
      </Stack>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={copy}
        className="shrink-0"
      >
        {state === 'copied' ? (
          <CheckIcon
            weight="bold"
            aria-hidden="true"
            className="text-success"
          />
        ) : (
          <CopyIcon weight="bold" aria-hidden="true" />
        )}
        <span className="max-phone:sr-only">{label}</span>
      </Button>
      {state !== 'idle' ? (
        <span className="sr-only" role="status" aria-live="polite">
          {label}
        </span>
      ) : null}
    </li>
  )
}

export function skillFileHref(
  skillId: string,
  path: string,
  version: number | null = null,
): string {
  const segments = path
    .replace(/^\//u, '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
  const query = version === null ? '' : `?version=${version}`
  return `/skills/${skillId}/files/${segments.join('/')}${query}`
}

export function SkillsBreadcrumb({
  skill,
  current,
}: {
  skill?: { id: string; title: string }
  current: string
}) {
  const { t } = useT()
  return (
    <PageBreadcrumb aria-label={t('project.location')}>
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbLink asChild>
            <Link to="/skills" viewTransition>
              {t('skills.title')}
            </Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator />
        {skill ? (
          <>
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbLink asChild>
                <Link
                  to={`/skills/${skill.id}`}
                  viewTransition
                  className="truncate"
                >
                  {skill.title}
                </Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
          </>
        ) : null}
        <BreadcrumbItem>
          <BreadcrumbPage>{current}</BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </PageBreadcrumb>
  )
}

export function OfficialSampleLink({ starter }: { starter: SkillStarterId }) {
  const { t, locale } = useT()
  return (
    <a
      href={showcaseUrl(starter, locale)}
      target="_blank"
      rel="noopener"
      className={cn(
        skillLinkClassName,
        'inline-flex items-center gap-1 self-start text-sm',
      )}
    >
      {t('vw.skillOfficialSample')}
      <span className="sr-only">{t('vw.skillOfficialSampleNewTab')}</span>
      <ArrowSquareOutIcon size={14} aria-hidden="true" />
    </a>
  )
}
