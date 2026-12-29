import { CLI_INVOCATION } from '@artifactshare/contract'
import {
  BaseControl,
  defineIntent,
  memoize,
  useControl,
  useFormData,
  type FieldMetadata,
  type FormError,
} from '@conform-to/react/future'
import {
  CheckCircleIcon,
  CircleNotchIcon,
  GithubLogoIcon,
  LaptopIcon,
  SparkleIcon,
  WarningCircleIcon,
  WarningIcon,
} from '@phosphor-icons/react'
import { useState, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import {
  Link,
  useFetcher,
  useLocation,
  type FetcherWithComponents,
} from 'react-router'
import { CopyableCodeBlock } from '~/components/app/copyable-code-block'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import { SubmitButton } from '~/components/form/submit-button'
import { Stack } from '~/components/layout/stack'
import { Alert, AlertTitle } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import { Field, FieldError, FieldLabel } from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@artifactshare/ui/tabs'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { useForm, useIntent } from '~/lib/forms'
import { signInReturnHref } from '~/lib/session-expired'
import {
  readRepositorySuggestions,
  readSkillSourceCheck,
  SKILL_ONLY_ME_PLACE,
  SKILL_PUBLISH_INTENT,
  SKILL_SOURCE_PROBLEM_KEYS,
  skillSourceFormSchema,
  type SkillPublishRefusal,
  type SkillPublishReply,
  type SkillSourceCheck,
  type SkillSourceCheckFailure,
} from '~/lib/skill-source-form'
import { useSettingsFormResult } from '../settings/+lib/settings-form-result'
import { cn } from '@artifactshare/ui/utils'
import {
  skillPublishPlan,
  type SkillPublishPlan,
} from '../+lib/skill-publish-plan'
import { skillLinkClassName } from './skill-catalog'
import {
  joinSentences,
  placeLabel,
  SKILL_OUTCOME_ID,
  SkillPublishOutcome,
  useSkillOutcomeText,
} from './skill-publish-outcome'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

const ONLY_ME = 'only-me'
const SOURCE_FORM_ID = 'skill-source-form'
const SOURCE_FIELD = 'source'
const AUDIENCE_ID = 'skill-publish-audience'
const OPEN_ID = 'skill-publish-open-existing'
const HEADING_STOP = { en: '.', ja: '。' } as const

const SOURCE_INTENTS = {
  check: defineIntent<(name: string) => void>({
    touch: ({ name, payload }) => name === payload,
  }),
  review: defineIntent<() => void>({ touch: () => true }),
}

const REFUSAL_KEYS = {
  'self-upload-disabled': 'skills.publish.problem.selfUploadDisabled',
  'key-kind-mismatch': 'skills.publish.problem.keyKindMismatch',
  'key-target-moved': 'skills.publish.problem.keyTargetMoved',
  failed: 'skills.publish.problem.failed',
  'submission-interrupted': 'settings.submissionInterrupted',
} as const satisfies Record<SkillPublishRefusal, TKey>

const CHECK_FAILURE_KEYS = {
  offline: 'settings.submissionInterrupted',
  'signed-out': 'skills.publish.check.signedOut',
  unavailable: 'skills.publish.check.unavailable',
} as const satisfies Record<SkillSourceCheckFailure, TKey>
const CHECK_FAILURE_ID = 'skill-source-check-failure'
const REPOSITORIES_ID = 'skill-source-repositories'

type PublishTab = 'github' | 'local' | 'ai'
type AudienceControl = ReturnType<typeof useControl<string>>
type PublishFetcher = FetcherWithComponents<SkillPublishReply>
type FoundSource = Extract<SkillSourceCheck, { ok: true }>
type SourceCheck = {
  source: string
  answer: SkillSourceCheck | SkillSourceCheckFailure | 'checking'
  fromPost: boolean
  quiet: boolean
}
type ShownCheck = SourceCheck['answer'] | null
type CheckFocus = 'field' | 'found' | 'failure'

const SUBMIT_LABELS = {
  post: 'skills.publish.submit',
  version: 'skills.publish.submitVersion',
  source: 'skills.publish.submitSource',
} as const satisfies Record<NonNullable<SkillPublishPlan['submit']>, TKey>

const footerClassName =
  'bg-muted sticky -bottom-4 flex-row flex-wrap items-center justify-end'

function sourceInput() {
  const input = document.forms
    .namedItem(SOURCE_FORM_ID)
    ?.elements.namedItem(SOURCE_FIELD)
  return input instanceof HTMLInputElement ? input : null
}

function sourceError(key: TKey): FormError<TKey[]> {
  return { formErrors: [], fieldErrors: { [SOURCE_FIELD]: [key] } }
}

function checkError(answer: SkillSourceCheck) {
  return answer.ok
    ? null
    : sourceError(SKILL_SOURCE_PROBLEM_KEYS[answer.problem])
}

function checkSummary(shown: ShownCheck): TKey | null {
  if (shown === null) return null
  if (shown === 'checking') return 'skills.publish.github.loading'
  if (typeof shown === 'string') return CHECK_FAILURE_KEYS[shown]
  return shown.ok
    ? 'skills.publish.github.found'
    : SKILL_SOURCE_PROBLEM_KEYS[shown.problem]
}

function checkFocus(shown: ShownCheck): CheckFocus | null {
  if (shown === null || shown === 'checking') return null
  if (typeof shown === 'string') return 'failure'
  return shown.ok ? 'found' : 'field'
}

function settledAnswer(check: SourceCheck | null, source: string) {
  return check?.source === source && typeof check.answer === 'object'
    ? check.answer
    : null
}

function leavesSourceForCheck(event: {
  target: { name: string }
  relatedTarget: EventTarget | null
}) {
  return (
    event.target.name === SOURCE_FIELD &&
    sourceInput()?.value.trim() !== '' &&
    !(
      event.relatedTarget instanceof HTMLButtonElement &&
      event.relatedTarget.matches(':active')
    )
  )
}

function focusNode(node: HTMLElement | null) {
  node?.focus()
}

function isPaste(event: { nativeEvent: Event }) {
  const { inputType } = event.nativeEvent as Partial<InputEvent>
  return inputType === 'insertFromPaste' || inputType === 'insertFromDrop'
}

export function SkillPublishDialog({
  open,
  onOpenChange,
  initialSource,
  initialTab,
  returnFocusId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialSource: string
  initialTab: PublishTab
  returnFocusId: string
}) {
  const { t } = useT()
  const [tab, setTab] = useState<PublishTab>(initialTab)
  const publish = useFetcher<SkillPublishReply>()
  const publishing = publish.state !== 'idle'
  const intent = useIntent<typeof SOURCE_INTENTS>(SOURCE_FORM_ID)
  const close = () => {
    if (!publishing) onOpenChange(false)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent
        closeLabel={t('common.close')}
        className="max-h-dvh scroll-pb-32 overflow-y-auto sm:max-w-xl sm:scroll-pb-24"
        closeDisabled={publishing}
        onOpenAutoFocus={(event) => {
          const input = sourceInput()
          if (!input) return
          event.preventDefault()
          input.focus()
          if (input.value.trim() !== '') intent.check(SOURCE_FIELD)
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          document.getElementById(returnFocusId)?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('skills.publish.title')}</DialogTitle>
          <DialogDescription>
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
            <GitHubSourceForm
              initialSource={initialSource}
              publish={publish}
              onCancel={close}
            />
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

function GitHubSourceForm({
  initialSource,
  publish,
  onCancel,
}: {
  initialSource: string
  publish: PublishFetcher
  onCancel: () => void
}) {
  const pending = publish.state !== 'idle'
  const [place, setPlace] = useState(SKILL_ONLY_ME_PLACE)
  const audience = useControl<string>({
    defaultValue: place,
    onFocus: () => document.getElementById(AUDIENCE_ID)?.focus(),
  })
  const { lastResult, outcome, formProps } = useSettingsFormResult(
    publish.data,
    pending,
  )
  const sourceCheck = useSourceCheck()
  const suggestions = useRepositorySuggestions()
  const { form, fields, intent } = useForm(skillSourceFormSchema, {
    id: SOURCE_FORM_ID,
    lastResult,
    defaultValue: { source: initialSource },
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    intents: SOURCE_INTENTS,
    onValidate({ intent: trigger, error, schemaValue }) {
      return schemaValue
        ? sourceCheck.validate(schemaValue.source, trigger?.type)
        : error
    },
    onBlur(event) {
      if (leavesSourceForCheck(event)) intent.check(SOURCE_FIELD)
    },
    onInput(event) {
      if (event.target.name !== SOURCE_FIELD) return
      sourceCheck.edited()
      if (!isPaste(event)) return
      event.preventDefault()
      intent.check(SOURCE_FIELD)
    },
  })
  const typed = useFormData(
    SOURCE_FORM_ID,
    (data) => data.get(SOURCE_FIELD) ?? '',
    { fallback: initialSource },
  )
  const current = skillSourceFormSchema.shape.source.safeParse(typed).data
  const { shown, found, waiting, focus, announcement } =
    sourceCheck.view(current)
  const { view, spoken } = useFoundView(found, place, announcement)
  const props = formProps(form.props)
  const choosePlace = (choice: string) => {
    sourceCheck.placeChanged()
    setPlace(choice)
    audience.change(choice)
  }
  const goToNextStep = () =>
    document.getElementById(view?.open ? OPEN_ID : AUDIENCE_ID)?.focus()

  return (
    <publish.Form
      method="post"
      action="/skills"
      className="flex flex-col gap-5"
      {...props}
      onSubmit={(event) => {
        if (view?.plan.submit !== null) return props.onSubmit(event)
        event.preventDefault()
        goToNextStep()
      }}
      onKeyDown={(event) => {
        if (
          event.key !== 'Enter' ||
          event.nativeEvent.isComposing ||
          !(event.target instanceof HTMLInputElement) ||
          event.target.name !== SOURCE_FIELD ||
          view?.plan.submit !== null
        )
          return
        event.preventDefault()
        goToNextStep()
      }}
      aria-busy={pending || waiting || undefined}
    >
      <input type="hidden" name="intent" value={SKILL_PUBLISH_INTENT} />
      <SourceField
        field={fields.source}
        readOnly={pending || waiting}
        focusRef={focus === 'field' ? focusNode : undefined}
        repositories={suggestions.repositories}
        onFocus={suggestions.load}
      />
      <CheckAnnouncement text={spoken} />
      {typed.trim() === '' ? null : (
        <SourceStatus
          shown={shown}
          focus={focus}
          view={view}
          onRetry={() => {
            sourceInput()?.focus()
            intent.check(SOURCE_FIELD)
          }}
        />
      )}
      {view ? (
        <PublishOptions
          view={view}
          source={current}
          place={place}
          follow={fields.follow}
          projectId={fields.projectId}
          audience={audience}
          disabled={pending}
          onPlaceChange={choosePlace}
          onChoose={(choice) => {
            choosePlace(choice)
            document.getElementById(AUDIENCE_ID)?.focus()
          }}
        />
      ) : null}
      {outcome ? <PublishRefusal code={outcome.code} /> : null}
      <PublishFooter
        busy={pending ? 'posting' : waiting ? 'checking' : null}
        submit={view ? view.plan.submit : 'post'}
        open={view?.open ?? null}
        outcome={view !== null}
        review={
          current !== undefined && !found
            ? { name: form.intentName, value: intent.review.serialize() }
            : undefined
        }
        onCancel={onCancel}
      />
    </publish.Form>
  )
}

type FoundView = {
  found: FoundSource
  plan: SkillPublishPlan
  heading: string
  open: { id: string; name: string } | null
}

function foundHeading(
  t: ReturnType<typeof useT>['t'],
  found: FoundSource,
  plan: SkillPublishPlan,
) {
  const name = found.skill.name
  if (plan.at?.own) return t('skills.publish.github.existing', { name })
  if (plan.at?.moved)
    return t('skills.publish.github.moved', {
      name,
      place: placeLabel(t, plan.at.moved.to),
    })
  return t('skills.publish.github.found')
}

function useFoundView(
  found: FoundSource | null,
  place: string,
  announcement: TKey | null,
): { view: FoundView | null; spoken: string | null } {
  const { t, locale } = useT()
  const outcomeText = useSkillOutcomeText()
  if (!found)
    return { view: null, spoken: announcement ? t(announcement) : null }
  const plan = skillPublishPlan(found, place)
  const heading = foundHeading(t, found, plan)
  return {
    view: {
      found,
      plan,
      heading,
      open: plan.openId ? { id: plan.openId, name: found.skill.name } : null,
    },
    spoken: announcement
      ? joinSentences(locale, [
          `${heading}${HEADING_STOP[locale]}`,
          outcomeText(found, place, plan),
        ])
      : null,
  }
}

function useSourceCheck() {
  const [check, setCheck] = useState<SourceCheck | null>(null)
  const [readCheck] = useState(() => memoize(readSkillSourceCheck))
  const settle = (source: string, answer: SourceCheck['answer']) =>
    setCheck((current) =>
      current?.source === source ? { ...current, answer } : current,
    )
  const start = (source: string, fromPost: boolean) => {
    const current = check?.source === source ? check : null
    if (current?.answer !== 'checking') readCheck.clearCache()
    setCheck({
      source,
      answer: 'checking',
      fromPost:
        fromPost || (current?.answer === 'checking' && current.fromPost),
      quiet: false,
    })
    return readCheck(source).then((answer) => {
      settle(source, answer)
      return typeof answer === 'object' ? checkError(answer) : null
    })
  }
  return {
    validate(source: string, trigger: string | undefined) {
      if (trigger === 'review') return start(source, true)
      const answer = settledAnswer(check, source)
      if (answer) return checkError(answer)
      const checking = check?.source === source && check.answer === 'checking'
      if (trigger === 'validate' && !checking) return null
      return start(source, false)
    },
    edited() {
      if (check?.fromPost || check?.quiet)
        setCheck({ ...check, fromPost: false, quiet: false })
    },
    placeChanged() {
      if (check && (check.fromPost || !check.quiet))
        setCheck({ ...check, fromPost: false, quiet: true })
    },
    view(source: string | undefined) {
      const shown = check && check.source === source ? check.answer : null
      const fromPost = check?.fromPost === true
      return {
        shown,
        found: typeof shown === 'object' && shown?.ok ? shown : null,
        waiting: fromPost && shown === 'checking',
        focus: fromPost ? checkFocus(shown) : null,
        announcement: fromPost || check?.quiet ? null : checkSummary(shown),
      }
    },
  }
}

function useRepositorySuggestions() {
  const [repositories, setRepositories] = useState<string[] | null>(null)
  return {
    repositories: repositories ?? [],
    load() {
      if (repositories !== null) return
      setRepositories([])
      void readRepositorySuggestions().then(setRepositories)
    },
  }
}

function SourceField({
  field,
  readOnly,
  focusRef,
  repositories,
  onFocus,
}: {
  field: FieldMetadata<string, TKey[]>
  readOnly: boolean
  focusRef: Ref<HTMLInputElement> | undefined
  repositories: string[]
  onFocus: () => void
}) {
  const { t } = useT()
  const error = field.errors?.[0]
  const suggested = repositories.length > 0
  const describedBy = [
    error ? field.errorId : null,
    suggested ? field.descriptionId : null,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={field.id}>
        {t('skills.publish.github.url')}
      </FieldLabel>
      <Input
        ref={focusRef}
        id={field.id}
        name={field.name}
        defaultValue={field.defaultValue}
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        required
        readOnly={readOnly}
        placeholder="https://github.com/owner/repo/tree/main/skills/name"
        list={suggested ? REPOSITORIES_ID : undefined}
        onFocus={onFocus}
        aria-invalid={field.ariaInvalid}
        aria-describedby={describedBy || undefined}
        className="font-mono text-xs"
      />
      {suggested ? (
        <>
          <datalist id={REPOSITORIES_ID}>
            {repositories.map((repository) => (
              <option
                key={repository}
                value={`https://github.com/${repository}`}
              />
            ))}
          </datalist>
          <p
            id={field.descriptionId}
            className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
          >
            {t('skills.publish.github.suggestions')}
          </p>
        </>
      ) : null}
      {error ? (
        <FieldError id={field.errorId} announce={false}>
          {t(error)}
        </FieldError>
      ) : null}
    </Field>
  )
}

function SourceStatus({
  shown,
  focus,
  view,
  onRetry,
}: {
  shown: ShownCheck
  focus: CheckFocus | null
  view: FoundView | null
  onRetry: () => void
}) {
  return (
    <>
      {shown === 'checking' ? <CheckingStatus /> : null}
      {view ? (
        <FoundSkill
          skill={view.found.skill}
          heading={view.heading}
          headingRef={focus === 'found' ? focusNode : undefined}
        />
      ) : null}
      {shown === 'offline' ||
      shown === 'signed-out' ||
      shown === 'unavailable' ? (
        <CheckFailure
          failure={shown}
          focus={focus === 'failure'}
          onRetry={onRetry}
        />
      ) : null}
    </>
  )
}

function CheckAnnouncement({ text }: { text: string | null }) {
  return (
    <p role="status" className="sr-only">
      {text}
    </p>
  )
}

function CheckFailure({
  failure,
  focus,
  onRetry,
}: {
  failure: SkillSourceCheckFailure
  focus: boolean
  onRetry: () => void
}) {
  const { t } = useT()
  const location = useLocation()
  const ref = focus ? focusNode : undefined
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p
        id={CHECK_FAILURE_ID}
        className="text-foreground m-0 flex min-w-0 items-start gap-2 text-sm text-pretty"
      >
        <WarningCircleIcon
          aria-hidden="true"
          className="text-warning mt-0.5 size-4 shrink-0"
        />
        {t(CHECK_FAILURE_KEYS[failure])}
      </p>
      {failure === 'signed-out' ? (
        <Link
          ref={ref}
          to={signInReturnHref(location)}
          aria-describedby={CHECK_FAILURE_ID}
          className={cn(
            skillLinkClassName,
            'text-sm max-sm:inline-flex max-sm:min-h-11 max-sm:items-center',
          )}
        >
          {t('reauth.cta')}
        </Link>
      ) : (
        <Button
          ref={ref}
          type="button"
          variant="outline"
          size="sm"
          className="max-sm:min-h-11"
          aria-describedby={CHECK_FAILURE_ID}
          onClick={onRetry}
        >
          {t('skills.publish.check.retry')}
        </Button>
      )}
    </div>
  )
}

function CheckingStatus() {
  const { t } = useT()
  return (
    <p className="text-muted-foreground m-0 flex items-center gap-2 text-sm">
      <CircleNotchIcon
        aria-hidden="true"
        className="size-4 motion-safe:animate-spin motion-safe:[animation-duration:var(--anim-spin-duration)]"
      />
      {t('skills.publish.github.loading')}
    </p>
  )
}

const FOLLOW_CHOICES = [
  ['follow', 'skills.publish.follow.on'],
  ['pin', 'skills.publish.follow.off'],
] as const

function PublishOptions({
  view: { found, plan },
  source,
  place,
  follow,
  projectId,
  audience,
  disabled,
  onPlaceChange,
  onChoose,
}: {
  view: FoundView
  source: string | undefined
  place: string
  follow: FieldMetadata<string, TKey[]>
  projectId: FieldMetadata<string, TKey[]>
  audience: AudienceControl
  disabled: boolean
  onPlaceChange: (place: string) => void
  onChoose: (place: string) => void
}) {
  return (
    <>
      <AudienceField
        field={projectId}
        control={audience}
        place={place}
        projects={found.projects}
        disabled={disabled}
        onChange={onPlaceChange}
      >
        <SkillPublishOutcome
          found={found}
          destination={place}
          plan={plan}
          onChoose={onChoose}
        />
      </AudienceField>
      {plan.submit === null ? null : (
        <FollowField
          key={source}
          field={follow}
          name={found.skill.name}
          plan={plan}
          disabled={disabled}
        />
      )}
    </>
  )
}

function FollowField({
  field,
  name,
  plan,
  disabled,
}: {
  field: FieldMetadata<string, TKey[]>
  name: string
  plan: SkillPublishPlan
  disabled: boolean
}) {
  const { t } = useT()
  const [chosen, setChosen] = useState<string | null>(null)
  const value = chosen ?? plan.followDefault
  const current = plan.currentFollow
  const changes = current !== null && value !== current
  const changesId = `${field.id}-changes`
  const label = (choice: string) =>
    t(
      choice === 'follow'
        ? 'skills.publish.follow.on'
        : 'skills.publish.follow.off',
    )
  return (
    <fieldset
      className="m-0 flex flex-col gap-2 border-0 p-0"
      aria-describedby={changes ? changesId : undefined}
    >
      <legend className="text-foreground mb-2 p-0 text-sm font-medium">
        {t('skills.publish.follow.legend')}
      </legend>
      <RadioGroup
        name={field.name}
        value={value}
        onValueChange={(next) => {
          flushSync(() => setChosen(next))
          document
            .getElementById(changesId)
            ?.scrollIntoView({ block: 'nearest' })
        }}
        disabled={disabled}
        className="gap-3"
      >
        {FOLLOW_CHOICES.map(([choice, choiceLabel]) => (
          <label
            key={choice}
            className="text-foreground flex cursor-pointer items-center gap-2 text-sm"
          >
            <RadioGroupItem value={choice} />
            {t(choiceLabel)}
          </label>
        ))}
      </RadioGroup>
      <div id={changesId} role="status" className="scroll-mb-16">
        {current !== null && changes ? (
          <p className="text-foreground m-0 flex items-start gap-2 text-xs leading-5 text-pretty">
            <WarningIcon
              aria-hidden="true"
              className="text-warning mt-0.5 size-4 shrink-0"
            />
            {t('skills.publish.follow.changes', {
              name,
              current: label(current),
              next: label(value),
            })}
          </p>
        ) : null}
      </div>
    </fieldset>
  )
}

function AudienceField({
  field,
  control,
  place,
  projects,
  disabled,
  onChange,
  children,
}: {
  field: FieldMetadata<string, TKey[]>
  control: AudienceControl
  place: string
  projects: FoundSource['projects']
  disabled: boolean
  onChange: (place: string) => void
  children: ReactNode
}) {
  const { t } = useT()
  const id = AUDIENCE_ID
  const audience = control.value || ONLY_ME
  const project = projects.find((choice) => choice.id === audience)
  const error = field.errors?.[0]
  return (
    <Field data-invalid={error ? true : undefined}>
      <BaseControl
        name={field.name}
        defaultValue={place}
        ref={control.register}
      />
      <FieldLabel htmlFor={id}>{t('skills.publish.audience.label')}</FieldLabel>
      <Select
        value={audience}
        onValueChange={(value) =>
          onChange(value === ONLY_ME ? SKILL_ONLY_ME_PLACE : value)
        }
        disabled={disabled}
      >
        <SelectTrigger
          id={id}
          className="w-full max-w-sm"
          aria-invalid={field.ariaInvalid}
          aria-describedby={[
            error ? field.errorId : null,
            SKILL_OUTCOME_ID,
            field.descriptionId,
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <SelectValue>
            {project
              ? t('skills.audience.project', { name: project.name })
              : t('skills.audience.onlyMe')}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ONLY_ME}>{t('skills.audience.onlyMe')}</SelectItem>
          {projects.map((choice) => (
            <SelectItem key={choice.id} value={choice.id}>
              {t('skills.audience.project', { name: choice.name })}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? (
        <FieldError id={field.errorId} announce={false}>
          {t(error)}
        </FieldError>
      ) : null}
      {children}
      <p
        id={field.descriptionId}
        className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
      >
        {t('skills.publish.audience.help', {
          button: t('skills.detail.openFull'),
        })}
      </p>
    </Field>
  )
}

function PublishRefusal({ code }: { code: SkillPublishRefusal }) {
  const { t } = useT()
  return (
    <Alert
      ref={(node) => node?.scrollIntoView({ block: 'nearest' })}
      variant="destructive"
      className="scroll-mb-24"
    >
      <WarningCircleIcon aria-hidden="true" />
      <AlertTitle className="text-pretty">{t(REFUSAL_KEYS[code])}</AlertTitle>
    </Alert>
  )
}

function PublishFooter({
  busy,
  submit,
  open,
  outcome,
  review,
  onCancel,
}: {
  busy: 'posting' | 'checking' | null
  submit: SkillPublishPlan['submit']
  open: { id: string; name: string } | null
  outcome: boolean
  review: { name: string; value: string } | undefined
  onCancel: () => void
}) {
  const { t } = useT()
  const posting = busy === 'posting'
  return (
    <DialogFooter className={footerClassName}>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          aria-disabled={posting || undefined}
          className={`${lockedClassName} max-sm:min-h-11`}
          onClick={onCancel}
        >
          {t('skills.publish.cancel')}
        </Button>
        {submit === null && open ? (
          <Button asChild className="max-sm:min-h-11">
            <Link
              id={OPEN_ID}
              to={`/skills/${open.id}`}
              aria-describedby={outcome ? SKILL_OUTCOME_ID : undefined}
            >
              {t('skills.publish.openSkill', { name: open.name })}
            </Link>
          </Button>
        ) : (
          <SubmitButton
            label={t(SUBMIT_LABELS[submit ?? 'post'])}
            pendingLabel={t(
              posting ? 'skills.publish.submitting' : 'skills.publish.checking',
            )}
            pending={busy !== null}
            className="max-sm:min-h-11"
            aria-describedby={outcome ? SKILL_OUTCOME_ID : undefined}
            {...review}
          />
        )}
      </div>
    </DialogFooter>
  )
}

function FoundSkill({
  skill,
  heading,
  headingRef,
}: {
  skill: FoundSource['skill']
  heading: string
  headingRef: Ref<HTMLHeadingElement> | undefined
}) {
  const { t, tPlural } = useT()
  return (
    <section
      aria-labelledby="skill-source-found"
      className="border-border bg-card rounded-[var(--r-lg)] border p-4"
    >
      <h3
        ref={headingRef}
        id="skill-source-found"
        tabIndex={-1}
        aria-describedby={SKILL_OUTCOME_ID}
        className={cn(
          'text-foreground m-0 mb-3 flex items-start gap-1.5 text-sm font-semibold wrap-break-word',
          focusReturnTargetClassName,
        )}
      >
        <CheckCircleIcon
          aria-hidden="true"
          className="text-success mt-0.5 size-4 shrink-0"
        />
        <span className="min-w-0">{heading}</span>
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
        <dd className="m-0 flex min-w-0 flex-col gap-1.5">
          <p className="m-0 line-clamp-6 text-pretty [overflow-wrap:anywhere]">
            <DescriptionLead description={skill.description} />
          </p>
          {charactersOf(skill.description).length > DESCRIPTION_LEAD_CHARS ? (
            <p className="text-muted-foreground m-0 text-xs leading-5 text-pretty">
              {t('skills.publish.github.descriptionLead')}
            </p>
          ) : null}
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

const DESCRIPTION_LEAD_CHARS = 60

function charactersOf(text: string): string[] {
  return Array.from(text)
}

function DescriptionLead({ description }: { description: string }) {
  const characters = charactersOf(description)
  return (
    <>
      <mark className="bg-muted text-foreground rounded-[var(--r-sm)] box-decoration-clone">
        {characters.slice(0, DESCRIPTION_LEAD_CHARS).join('')}
      </mark>
      <span className="text-muted-foreground">
        {characters.slice(DESCRIPTION_LEAD_CHARS).join('')}
      </span>
    </>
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
      <DialogClose asChild>
        <Button type="button" variant="outline" className="max-sm:min-h-11">
          {t('skills.publish.close')}
        </Button>
      </DialogClose>
    </DialogFooter>
  )
}
