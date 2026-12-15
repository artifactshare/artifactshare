import {
  ArrowSquareOutIcon,
  PlusIcon,
  PuzzlePieceIcon,
  TerminalIcon,
} from '@phosphor-icons/react'
import { useState } from 'react'
import { Form, Link, useFetcher, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import type { Route } from './+types/skills'
import {
  AppPageHeader,
  AppPageHeaderActions,
  AppPageHeaderMain,
  AppPageHeaderTitle,
} from '~/components/app/app-page-header'
import { listMainClassName } from '~/components/app/page-shell-styles'
import { Stack } from '~/components/layout/stack'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { useFetcherResult } from '~/hooks/use-fetcher-result'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { pageTitleMeta } from '~/lib/page-title'
import {
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { interruptedOutcome } from '~/lib/settings-confirmation'
import { skillStarter } from '~/lib/skill-starters'
import { cn } from '~/lib/utils'
import type { SkillCatalogEntry } from '~/services/skill/skill-catalog.server'
import type { OfficialSkill } from '~/services/skill/skill-official.server'
import {
  SkillAudienceLabel,
  SkillDefaultBadges,
  SkillDefaultChainBand,
  skillLinkClassName,
  SkillOwner,
  SkillsAboutLink,
} from './+components/skill-catalog'
import { SkillPublishDialog } from './+components/skill-publish-dialog'
import {
  OFFICIAL_SKILL_INTENT,
  SKILL_SHOWCASE_URLS,
  type OfficialSkillRefusal,
  type OfficialSkillReply,
} from './+lib/skill-starters'
import {
  applyOfficialSkill,
  loadSkillsPage,
  publishSkillSource,
} from './+lib/skills.server'
import {
  filterSkills,
  readSkillFilter,
  SKILL_FILTERS,
  skillFilterCounts,
  skillsUrl,
} from './+lib/skills-filter'

export function loader({ context }: Route.LoaderArgs) {
  return loadSkillsPage(context)
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (_submission, form) =>
    interruptedOutcome(
      form.get('intent') === OFFICIAL_SKILL_INTENT
        ? OFFICIAL_SKILL_INTENT
        : 'publish',
    ),
  )
}

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData()
  if (form.get('intent') === OFFICIAL_SKILL_INTENT)
    return runConfirmedMutation(() => applyOfficialSkill(context, form))
  return runConfirmedMutation(() => publishSkillSource(context, form))
}

export const meta = pageTitleMeta('skills.title')

type PublishDialogState = { open: boolean; opened: number }

const PUBLISH_OPENER_ID = 'skill-publish-open'

const FILTER_LABELS = {
  all: 'skills.filter.all',
  defaults: 'skills.filter.defaults',
  mine: 'skills.filter.mine',
} as const

export default function SkillsPage({ loaderData }: Route.ComponentProps) {
  const { t } = useT()
  const { catalog, officials, canAdd } = loaderData
  const { skills, chain } = catalog
  const [params] = useSearchParams()
  const filter = readSkillFilter(params.get('show'))
  const query = params.get('q') ?? ''
  const counts = skillFilterCounts(skills)
  const shown = filterSkills(skills, filter, query)
  const [dialog, setDialog] = useState<PublishDialogState>({
    open: false,
    opened: 0,
  })

  return (
    <main className={listMainClassName}>
      <AppPageHeader>
        <AppPageHeaderMain>
          <AppPageHeaderTitle>{t('skills.title')}</AppPageHeaderTitle>
          <p className="text-muted-foreground mt-1 max-w-(--spacing-guide-shell-prose-max) text-sm text-pretty">
            {t('skills.definition')} <SkillsAboutLink />
          </p>
        </AppPageHeaderMain>
        <AppPageHeaderActions>
          <Button
            id={PUBLISH_OPENER_ID}
            size="sm"
            onClick={() =>
              setDialog((current) => ({
                open: true,
                opened: current.opened + 1,
              }))
            }
          >
            <PlusIcon weight="bold" aria-hidden="true" />
            {t('skills.publish.open')}
          </Button>
        </AppPageHeaderActions>
      </AppPageHeader>

      <SkillPublishDialog
        key={dialog.opened}
        open={dialog.open}
        onOpenChange={(open) => setDialog((current) => ({ ...current, open }))}
        initialSource=""
        initialTab="github"
        returnFocusId={PUBLISH_OPENER_ID}
      />

      {chain.effective === null ? null : (
        <SkillDefaultChainBand chain={chain} />
      )}

      <OfficialSkills officials={officials} canAdd={canAdd} />

      <section aria-labelledby="skills-workspace-title" className="mt-10">
        <h2
          id="skills-workspace-title"
          className="text-foreground m-0 mb-3 text-base font-semibold"
        >
          {t('skills.workspace.title')}
        </h2>
        {skills.length === 0 ? (
          <p className="text-muted-foreground border-divider m-0 border-t py-4 text-sm">
            {t('skills.workspace.empty')}
          </p>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <nav
                aria-label={t('skills.filter.label')}
                className="max-phone:w-full max-phone:overflow-x-auto flex min-w-0 gap-2"
              >
                {SKILL_FILTERS.map((value) => (
                  <Link
                    key={value}
                    to={skillsUrl(value, query)}
                    aria-current={filter === value ? 'page' : undefined}
                    className={cn(
                      'rounded-full border px-3 py-1 text-sm whitespace-nowrap no-underline',
                      filter === value
                        ? 'border-link bg-link-soft text-link font-medium'
                        : 'border-divider text-muted-foreground hover:bg-accent',
                    )}
                  >
                    {t(FILTER_LABELS[value], { n: String(counts[value]) })}
                  </Link>
                ))}
              </nav>
              <Form
                key={query}
                method="get"
                action="/skills"
                role="search"
                className="max-phone:w-full w-64"
              >
                {filter !== 'all' ? (
                  <input type="hidden" name="show" value={filter} />
                ) : null}
                <label htmlFor="skills-search" className="sr-only">
                  {t('skills.search.label')}
                </label>
                <Input
                  id="skills-search"
                  name="q"
                  type="search"
                  defaultValue={query}
                  placeholder={t('skills.search.placeholder')}
                />
              </Form>
            </div>

            {shown.length === 0 ? (
              <p className="text-muted-foreground border-divider border-t py-8 text-center text-sm">
                {t('skills.noMatch')}
              </p>
            ) : (
              <>
                <SkillsTable skills={shown} />
                <SkillBlocks skills={shown} />
              </>
            )}
          </>
        )}
      </section>
    </main>
  )
}

function SkillName({ skill }: { skill: SkillCatalogEntry }) {
  const { t } = useT()
  return (
    <div className="flex min-w-0 items-start gap-3">
      <span
        aria-hidden="true"
        className="bg-muted text-muted-foreground grid size-8 shrink-0 place-items-center rounded-[var(--r-md)]"
      >
        <PuzzlePieceIcon size={16} weight="bold" />
      </span>
      <Stack gap="1" className="min-w-0">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <Link
            to={`/skills/${skill.id}`}
            className="text-foreground focus-visible:outline-ring text-sm font-semibold [overflow-wrap:anywhere] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {skill.title}
          </Link>
          {skill.hasScripts ? (
            <Badge variant="muted">
              <TerminalIcon weight="bold" aria-hidden="true" />
              {t('skills.scripts')}
            </Badge>
          ) : null}
        </span>
        <span className="text-muted-foreground line-clamp-2 text-sm text-pretty whitespace-normal">
          {skill.description}
        </span>
        <SkillOwner skill={skill} />
      </Stack>
    </div>
  )
}

function SkillCount({
  count,
  stem,
}: {
  count: number
  stem: 'skills.madeCount' | 'skills.userCount'
}) {
  const { tPlural } = useT()
  return (
    <span
      className={cn(
        'text-sm tabular-nums',
        count === 0 ? 'text-muted-foreground' : 'text-foreground',
      )}
    >
      {tPlural(stem, count)}
    </span>
  )
}

function SkillsTable({ skills }: { skills: SkillCatalogEntry[] }) {
  const { t } = useT()
  return (
    <Table className="max-wide:hidden table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead className="w-2/5">{t('skills.col.skill')}</TableHead>
          <TableHead className="w-1/6">{t('skills.col.audience')}</TableHead>
          <TableHead className="w-1/6">{t('skills.col.defaults')}</TableHead>
          <TableHead className="w-2/15 py-2 text-right whitespace-normal">
            {t('skills.col.users')}
          </TableHead>
          <TableHead className="w-2/15 py-2 text-right whitespace-normal">
            {t('skills.col.made')}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {skills.map((skill) => (
          <TableRow key={skill.id}>
            <TableCell className="py-3 align-top whitespace-normal">
              <SkillName skill={skill} />
            </TableCell>
            <TableCell className="py-3 align-top whitespace-normal">
              <SkillAudienceLabel audience={skill.audience} />
            </TableCell>
            <TableCell className="py-3 align-top whitespace-normal">
              <SkillDefaultBadges defaults={skill.defaults} />
            </TableCell>
            <TableCell className="py-3 text-right align-top">
              <SkillCount
                count={skill.recentUserCount}
                stem="skills.userCount"
              />
            </TableCell>
            <TableCell className="py-3 text-right align-top">
              <SkillCount count={skill.madeCount} stem="skills.madeCount" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function SkillBlocks({ skills }: { skills: SkillCatalogEntry[] }) {
  const { t } = useT()
  return (
    <ul className="wide:hidden border-divider m-0 list-none border-t p-0">
      {skills.map((skill) => (
        <li key={skill.id} className="border-divider border-b py-4">
          <SkillName skill={skill} />
          <dl className="mt-3 ml-11 grid grid-cols-[auto_1fr] items-start gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground text-xs leading-5">
              {t('skills.col.audience')}
            </dt>
            <dd className="m-0 min-w-0">
              <SkillAudienceLabel audience={skill.audience} />
            </dd>
            {skill.defaults.length > 0 ? (
              <>
                <dt className="text-muted-foreground text-xs leading-5">
                  {t('skills.col.defaults')}
                </dt>
                <dd className="m-0 min-w-0">
                  <SkillDefaultBadges defaults={skill.defaults} />
                </dd>
              </>
            ) : null}
            <dt className="text-muted-foreground text-xs leading-5">
              {t('skills.col.users')}
            </dt>
            <dd className="m-0">
              <SkillCount
                count={skill.recentUserCount}
                stem="skills.userCount"
              />
            </dd>
            <dt className="text-muted-foreground text-xs leading-5">
              {t('skills.col.made')}
            </dt>
            <dd className="m-0">
              <SkillCount count={skill.madeCount} stem="skills.madeCount" />
            </dd>
          </dl>
        </li>
      ))}
    </ul>
  )
}

const OFFICIAL_FAILURES = {
  'self-upload-disabled': 'settings.mySkill.error.officialNotAllowed',
  'official-failed': 'settings.mySkill.error.officialFailed',
  failed: 'settings.mySkill.error.failed',
  'submission-interrupted': 'settings.submissionInterrupted',
} as const satisfies Record<
  OfficialSkillRefusal | 'submission-interrupted',
  TKey
>

function OfficialSkills({
  officials,
  canAdd,
}: {
  officials: OfficialSkill[]
  canAdd: boolean
}) {
  const { t } = useT()
  return (
    <Stack gap="3" asChild>
      <section aria-labelledby="skills-official-title">
        <Stack gap="1">
          <h2
            id="skills-official-title"
            className="text-foreground m-0 text-base font-semibold"
          >
            {t('skills.official.title')}
          </h2>
          <p className="text-muted-foreground m-0 max-w-(--spacing-guide-shell-prose-max) text-sm text-pretty">
            {t('skills.official.lead')}
          </p>
        </Stack>
        <ul className="border-divider m-0 list-none border-t p-0">
          {officials.map((official) => (
            <OfficialSkillRow
              key={official.starter}
              official={official}
              canAdd={canAdd}
            />
          ))}
        </ul>
      </section>
    </Stack>
  )
}

function OfficialSkillRow({
  official,
  canAdd,
}: {
  official: OfficialSkill
  canAdd: boolean
}) {
  const { t } = useT()
  const starter = skillStarter(official.starter)
  const title = t(starter.title)
  const fetcher = useFetcher<OfficialSkillReply>()
  const pending = fetcher.state !== 'idle'
  useFetcherResult(fetcher, (result) => {
    if (result.ok) toast.success(t('skills.official.done', { title }))
  })
  const failure =
    fetcher.state === 'idle' && fetcher.data && !fetcher.data.ok
      ? OFFICIAL_FAILURES[fetcher.data.code]
      : null
  return (
    <li className="border-divider max-phone:flex-col flex items-start justify-between gap-3 border-b py-4">
      <span className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden="true"
          className="bg-muted text-muted-foreground grid size-8 shrink-0 place-items-center rounded-[var(--r-md)]"
        >
          <PuzzlePieceIcon size={16} weight="bold" />
        </span>
        <Stack gap="1" className="min-w-0">
          <strong className="text-foreground text-sm font-semibold">
            {title}
          </strong>
          <span className="text-muted-foreground text-sm text-pretty">
            {t(starter.description)}
          </span>
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <a
              href={SKILL_SHOWCASE_URLS[starter.id]}
              target="_blank"
              rel="noopener"
              className={cn(
                skillLinkClassName,
                'inline-flex items-center gap-1',
              )}
            >
              {t('vw.skillOfficialSample')}
              <span className="sr-only">
                {t('vw.skillOfficialSampleNewTab')}
              </span>
              <ArrowSquareOutIcon size={14} aria-hidden="true" />
            </a>
            {official.instance ? (
              <OfficialInstance instance={official.instance} />
            ) : null}
          </span>
          {failure ? (
            <p role="alert" className="text-destructive m-0 text-sm">
              {t(failure)}
            </p>
          ) : null}
        </Stack>
      </span>
      <span className="max-phone:ml-11 shrink-0">
        {official.myDefault ? (
          <SkillDefaultBadges defaults={[{ kind: 'user' }]} />
        ) : official.instance || canAdd ? (
          <fetcher.Form method="post" action="/skills">
            <input type="hidden" name="intent" value={OFFICIAL_SKILL_INTENT} />
            <input type="hidden" name="starter" value={starter.id} />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={pending}
              aria-label={
                pending ? undefined : t('skills.official.useNamed', { title })
              }
            >
              {t(pending ? 'skills.official.pending' : 'skills.official.use')}
            </Button>
          </fetcher.Form>
        ) : (
          <span className="text-muted-foreground block max-w-60 text-sm text-pretty">
            {t('skills.official.notAllowed')}
          </span>
        )}
      </span>
    </li>
  )
}

function OfficialInstance({
  instance,
}: {
  instance: NonNullable<OfficialSkill['instance']>
}) {
  const { t } = useT()
  const [before, after] = t('skills.official.instance', {
    name: '{name}',
  }).split('{name}')
  return (
    <span className="text-muted-foreground">
      {before}
      <Link to={`/skills/${instance.id}`} className={skillLinkClassName}>
        {instance.title}
      </Link>
      {after}
    </span>
  )
}
