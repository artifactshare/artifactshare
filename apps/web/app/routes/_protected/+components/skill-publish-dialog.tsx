import { CLI_INVOCATION } from '@artifactshare/contract'
import {
  CheckCircleIcon,
  CircleNotchIcon,
  GithubLogoIcon,
  LaptopIcon,
  SparkleIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { useId, useState } from 'react'
import { Link, useFetcher, type FetcherWithComponents } from 'react-router'
import { CopyableCodeBlock } from '~/components/app/copyable-code-block'
import { Stack } from '~/components/layout/stack'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import type { SkillSourceActionData } from '../+lib/skills.server'
import {
  SKILL_SOURCE_INTENTS,
  SKILL_SOURCE_PREVIEW_FETCHER,
} from '../+lib/skill-source-form'
import { SKILL_STARTERS } from '../+lib/skill-starters'
import { skillLinkClassName } from './skill-catalog'

const ONLY_ME = 'only-me'
const GITHUB_FOLDER =
  /^(?:github:[\w.-]+\/[\w.-]+\S*|https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\/tree\/\S+)?\/?)$/u

type PublishTab = 'github' | 'local' | 'ai'
type SourceFetcher = FetcherWithComponents<SkillSourceActionData>

const PROBLEM_KEYS: Record<
  Extract<SkillSourceActionData, { ok: false }>['problem'],
  TKey
> = {
  'invalid-source': 'skills.publish.problem.invalidSource',
  'repository-unavailable': 'skills.publish.problem.repositoryUnavailable',
  'ref-not-found': 'skills.publish.problem.refNotFound',
  'folder-not-found': 'skills.publish.problem.folderNotFound',
  'folder-too-large': 'skills.publish.problem.folderTooLarge',
  'invalid-skill': 'skills.publish.problem.invalidSkill',
  'self-upload-disabled': 'skills.publish.problem.selfUploadDisabled',
  'invalid-container': 'skills.publish.problem.invalidContainer',
  'key-kind-mismatch': 'skills.publish.problem.keyKindMismatch',
  failed: 'skills.publish.problem.failed',
}

const SHOWS_DETAIL = new Set(['invalid-skill', 'failed'])
const footerClassName =
  'bg-muted sticky -bottom-4 flex-row flex-wrap items-center justify-between'

export function submitSkillSourcePreview(
  fetcher: SourceFetcher,
  source: string,
) {
  const trimmed = source.trim()
  if (!GITHUB_FOLDER.test(trimmed)) return
  void fetcher.submit(
    { intent: SKILL_SOURCE_INTENTS.preview, source: trimmed },
    { method: 'post', action: '/skills' },
  )
}

export function SkillPublishDialog({
  open,
  onOpenChange,
  initialSource,
  initialTab,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialSource: string
  initialTab: PublishTab
}) {
  const { t } = useT()
  const [tab, setTab] = useState<PublishTab>(initialTab)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-dvh overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('skills.publish.title')}</DialogTitle>
          <DialogDescription className="text-pretty">
            {t('skills.publish.lead')}{' '}
            <Link to="/skills/about">{t('skills.publish.howTo')}</Link>
          </DialogDescription>
        </DialogHeader>
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as PublishTab)}
          className="gap-4"
        >
          <TabsList className="w-full" aria-label={t('skills.publish.methods')}>
            <TabsTrigger value="github">
              <GithubLogoIcon aria-hidden="true" className="max-phone:hidden" />
              {t('skills.publish.tab.github')}
            </TabsTrigger>
            <TabsTrigger value="local">
              <LaptopIcon aria-hidden="true" className="max-phone:hidden" />
              {t('skills.publish.tab.local')}
            </TabsTrigger>
            <TabsTrigger value="ai">
              <SparkleIcon aria-hidden="true" className="max-phone:hidden" />
              {t('skills.publish.tab.ai')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="github">
            <GitHubSourceForm initialSource={initialSource} />
          </TabsContent>
          <TabsContent value="local">
            <LocalFolderSteps />
          </TabsContent>
          <TabsContent value="ai">
            <AiPromptSteps />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

type FoundSource = Extract<SkillSourceActionData, { ok: true }>

function GitHubSourceForm({ initialSource }: { initialSource: string }) {
  const preview = useFetcher<SkillSourceActionData>({
    key: SKILL_SOURCE_PREVIEW_FETCHER,
  })
  const publish = useFetcher<SkillSourceActionData>()
  const [source, setSource] = useState(initialSource)
  const [follow, setFollow] = useState<string | null>(null)
  const [audience, setAudience] = useState(ONLY_ME)
  const trimmed = source.trim()
  const loading = preview.state !== 'idle'
  const current =
    !loading && preview.data?.source === trimmed ? preview.data : undefined
  const found = current?.ok ? current : null
  const publishing = publish.state !== 'idle'
  const failed = publishing ? undefined : publish.data
  const followValue = follow ?? (found?.followsByDefault ? 'follow' : 'pin')

  const change = (value: string) => {
    setSource(value)
    submitSkillSourcePreview(preview, value)
  }

  return (
    <publish.Form
      method="post"
      action="/skills"
      className="flex flex-col gap-5"
      aria-busy={publishing}
    >
      <input type="hidden" name="intent" value={SKILL_SOURCE_INTENTS.publish} />
      <input type="hidden" name="follow" value={followValue} />
      <input
        type="hidden"
        name="projectId"
        value={audience === ONLY_ME ? '' : audience}
      />
      <SourceField source={source} onChange={change} />
      {trimmed === '' ? (
        <StarterPicker onPick={change} />
      ) : (
        <div aria-live="polite">
          <PreviewStatus loading={loading} current={current} />
        </div>
      )}
      {found ? (
        <PublishOptions
          found={found}
          follow={followValue}
          onFollowChange={setFollow}
          audience={audience}
          onAudienceChange={setAudience}
          disabled={publishing}
        />
      ) : null}
      {failed && !failed.ok ? <SourceProblem problem={failed} /> : null}
      <PublishFooter canPost={found !== null} publishing={publishing} />
    </publish.Form>
  )
}

function SourceField({
  source,
  onChange,
}: {
  source: string
  onChange: (value: string) => void
}) {
  const { t } = useT()
  const id = useId()
  const [touched, setTouched] = useState(false)
  const trimmed = source.trim()
  const invalid = touched && trimmed !== '' && !GITHUB_FOLDER.test(trimmed)
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-foreground text-sm font-medium">
        {t('skills.publish.github.url')}
      </label>
      <Input
        id={id}
        name="source"
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={source}
        onChange={(event) => onChange(event.currentTarget.value)}
        onBlur={() => setTouched(true)}
        placeholder="https://github.com/owner/repo/tree/main/skills/name"
        aria-describedby={`${id}-help`}
        aria-invalid={invalid}
        className="font-mono text-xs"
      />
      <p
        id={`${id}-help`}
        className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
      >
        {t(
          invalid
            ? 'skills.publish.github.invalid'
            : 'skills.publish.github.help',
        )}
      </p>
    </div>
  )
}

function PreviewStatus({
  loading,
  current,
}: {
  loading: boolean
  current: SkillSourceActionData | undefined
}) {
  const { t } = useT()
  if (loading)
    return (
      <p className="text-muted-foreground m-0 flex items-center gap-2 text-sm">
        <Spinner />
        {t('skills.publish.github.loading')}
      </p>
    )
  if (!current) return null
  return current.ok ? (
    <FoundSkill skill={current.skill} />
  ) : (
    <SourceProblem problem={current} />
  )
}

function Spinner() {
  return (
    <CircleNotchIcon
      aria-hidden="true"
      className="size-4 motion-safe:animate-spin motion-safe:[animation-duration:var(--anim-spin-duration)]"
    />
  )
}

const FOLLOW_CHOICES = [
  ['follow', 'skills.publish.follow.on', 'skills.publish.follow.onHelp'],
  ['pin', 'skills.publish.follow.off', 'skills.publish.follow.offHelp'],
] as const

function PublishOptions({
  found,
  follow,
  onFollowChange,
  audience,
  onAudienceChange,
  disabled,
}: {
  found: FoundSource
  follow: string
  onFollowChange: (value: string) => void
  audience: string
  onAudienceChange: (value: string) => void
  disabled: boolean
}) {
  const { t } = useT()
  const id = useId()
  const project = found.projects.find((choice) => choice.id === audience)
  return (
    <>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="text-foreground mb-2 p-0 text-sm font-medium">
          {t('skills.publish.follow.legend')}
        </legend>
        <RadioGroup
          value={follow}
          onValueChange={onFollowChange}
          disabled={disabled}
          className="gap-3"
        >
          {FOLLOW_CHOICES.map(([value, label, help]) => (
            <label
              key={value}
              className="flex cursor-pointer items-start gap-2 text-sm"
            >
              <RadioGroupItem value={value} className="mt-0.5" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-foreground">{t(label)}</span>
                <span className="text-muted-foreground text-xs leading-5 text-pretty">
                  {t(help)}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-foreground text-sm font-medium">
          {t('skills.publish.audience.label')}
        </label>
        <Select
          value={audience}
          onValueChange={onAudienceChange}
          disabled={disabled}
        >
          <SelectTrigger
            id={id}
            className="w-full max-w-sm"
            aria-describedby={`${id}-help`}
          >
            <SelectValue>
              {project
                ? t('skills.audience.project', { name: project.name })
                : t('skills.audience.onlyMe')}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ONLY_ME}>
              {t('skills.audience.onlyMe')}
            </SelectItem>
            {found.projects.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {t('skills.audience.project', { name: choice.name })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p
          id={`${id}-help`}
          className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
        >
          {t('skills.publish.audience.help')}
        </p>
      </div>
    </>
  )
}

function PublishFooter({
  canPost,
  publishing,
}: {
  canPost: boolean
  publishing: boolean
}) {
  const { t } = useT()
  return (
    <DialogFooter className={footerClassName}>
      <Link to="/skills/about" className={`${skillLinkClassName} text-sm`}>
        {t('skills.aboutLink')}
      </Link>
      <div className="flex gap-2">
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t('skills.publish.cancel')}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={!canPost || publishing}>
          {publishing ? <Spinner /> : null}
          {t(
            publishing ? 'skills.publish.submitting' : 'skills.publish.submit',
          )}
        </Button>
      </div>
    </DialogFooter>
  )
}

function FoundSkill({ skill }: { skill: FoundSource['skill'] }) {
  const { t, tPlural } = useT()
  return (
    <section
      aria-labelledby="skill-source-found"
      className="border-border bg-card rounded-[var(--r-lg)] border p-4"
    >
      <h3
        id="skill-source-found"
        className="text-success m-0 mb-3 flex items-center gap-1.5 text-sm font-semibold"
      >
        <CheckCircleIcon aria-hidden="true" className="size-4 shrink-0" />
        {t('skills.publish.github.found')}
      </h3>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">
          {t('skills.publish.github.name')}
        </dt>
        <dd className="text-foreground m-0 min-w-0 font-mono font-semibold [overflow-wrap:anywhere]">
          {skill.name}
        </dd>
        <dt className="text-muted-foreground">
          {t('skills.publish.github.description')}
        </dt>
        <dd className="text-foreground m-0 line-clamp-3 min-w-0 text-pretty [overflow-wrap:anywhere]">
          {skill.description}
        </dd>
        <dt className="text-muted-foreground">
          {t('skills.publish.github.contents')}
        </dt>
        <dd className="text-foreground m-0 min-w-0">
          {tPlural('skills.publish.github.files', skill.fileCount)}
          {skill.scriptCount > 0
            ? ` · ${tPlural('skills.publish.github.scripts', skill.scriptCount)}`
            : ''}
        </dd>
      </dl>
    </section>
  )
}

function SourceProblem({
  problem,
}: {
  problem: Extract<SkillSourceActionData, { ok: false }>
}) {
  const { t } = useT()
  return (
    <Alert variant="destructive">
      <WarningCircleIcon aria-hidden="true" />
      <AlertTitle className="text-pretty">
        {t(PROBLEM_KEYS[problem.problem])}
      </AlertTitle>
      {SHOWS_DETAIL.has(problem.problem) ? (
        <AlertDescription className="font-mono text-xs [overflow-wrap:anywhere]">
          {problem.detail}
        </AlertDescription>
      ) : null}
    </Alert>
  )
}

function StarterPicker({ onPick }: { onPick: (url: string) => void }) {
  const { t } = useT()
  return (
    <section
      aria-labelledby="skill-starters-dialog"
      className="flex flex-col gap-2"
    >
      <h3
        id="skill-starters-dialog"
        className="text-muted-foreground m-0 text-xs font-medium"
      >
        {t('skills.starter.title')}
      </h3>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {SKILL_STARTERS.map((starter) => (
          <li key={starter.id}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onPick(starter.url)}
            >
              {t(starter.title)}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function useCopyLabels() {
  const { t } = useT()
  return {
    copy: t('skills.copy.copy'),
    copied: t('skills.copy.copied'),
    failed: t('skills.copy.failed'),
  }
}

function LocalFolderSteps() {
  const { t } = useT()
  const labels = useCopyLabels()
  const steps = [
    [`${CLI_INVOCATION} skill init <name>`, 'skills.publish.local.init'],
    [
      `${CLI_INVOCATION} skill publish <folder>`,
      'skills.publish.local.publish',
    ],
  ] as const
  return (
    <Stack gap="4">
      <p className="text-muted-foreground m-0 text-sm text-pretty">
        {t('skills.publish.local.lead')}
      </p>
      <ol className="m-0 flex list-none flex-col gap-4 p-0">
        {steps.map(([command, help], index) => (
          <li key={command} className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="bg-muted text-foreground grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium"
            >
              {index + 1}
            </span>
            <Stack gap="1.5" className="min-w-0 flex-1">
              <p className="text-foreground m-0 text-sm text-pretty">
                {t(help)}
              </p>
              <CopyableCodeBlock
                code={command}
                name="shell"
                compact
                wrap
                labels={labels}
              />
            </Stack>
          </li>
        ))}
      </ol>
      <p className="text-muted-foreground m-0 text-xs leading-5 text-pretty">
        {t('skills.publish.local.cliHelp')}{' '}
        <Link to="/guides/cli" className={skillLinkClassName}>
          {t('skills.publish.local.cliGuide')}
        </Link>
      </p>
      <CloseFooter />
    </Stack>
  )
}

function AiPromptSteps() {
  const { t } = useT()
  const labels = useCopyLabels()
  const prompt = t('skills.publish.ai.prompt')
  return (
    <Stack gap="4">
      <p className="text-muted-foreground m-0 text-sm text-pretty">
        {t('skills.publish.ai.lead')}
      </p>
      <CopyableCodeBlock
        code={prompt}
        name={t('skills.publish.ai.promptName')}
        compact
        wrap
        labels={labels}
        className="[&_pre]:font-sans [&_pre]:text-sm"
      >
        {prompt}
      </CopyableCodeBlock>
      <p className="text-muted-foreground m-0 text-xs leading-5 text-pretty">
        {t('skills.publish.ai.help')}
      </p>
      <CloseFooter />
    </Stack>
  )
}

function CloseFooter() {
  const { t } = useT()
  return (
    <DialogFooter className={footerClassName}>
      <Link to="/skills/about" className={`${skillLinkClassName} text-sm`}>
        {t('skills.aboutLink')}
      </Link>
      <DialogClose asChild>
        <Button type="button" variant="outline">
          {t('skills.publish.close')}
        </Button>
      </DialogClose>
    </DialogFooter>
  )
}
