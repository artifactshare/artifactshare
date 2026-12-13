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
} from '@phosphor-icons/react'
import { useId, useState, type Ref } from 'react'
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
import { Alert, AlertTitle } from '~/components/ui/alert'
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
import { Field, FieldError, FieldLabel } from '~/components/ui/field'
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
import { useForm, useIntent } from '~/lib/forms'
import { signInReturnHref } from '~/lib/session-expired'
import {
  readSkillSourceCheck,
  SKILL_PUBLISH_INTENT,
  SKILL_SOURCE_PROBLEM_KEYS,
  skillSourceFormSchema,
  type SkillPublishRefusal,
  type SkillPublishReply,
  type SkillSourceCheck,
  type SkillSourceCheckFailure,
} from '~/lib/skill-source-form'
import { useSettingsFormResult } from '../settings/+lib/settings-form-result'
import { cn } from '~/lib/utils'
import { SKILL_STARTERS } from '../+lib/skill-starters'
import { skillLinkClassName } from './skill-catalog'
import { lockedClassName } from '~/lib/locked-class-name'

const ONLY_ME = 'only-me'
const SOURCE_FORM_ID = 'skill-source-form'
const SOURCE_FIELD = 'source'

const SOURCE_INTENTS = {
  check: defineIntent<(name: string) => void>({
    touch: ({ name, payload }) => name === payload,
  }),
  review: defineIntent<() => void>({ touch: () => true }),
}

const REFUSAL_KEYS = {
  'self-upload-disabled': 'skills.publish.problem.selfUploadDisabled',
  'key-kind-mismatch': 'skills.publish.problem.keyKindMismatch',
  failed: 'skills.publish.problem.failed',
  'submission-interrupted': 'settings.submissionInterrupted',
} as const satisfies Record<SkillPublishRefusal, TKey>

const CHECK_FAILURE_KEYS = {
  offline: 'settings.submissionInterrupted',
  'signed-out': 'skills.publish.check.signedOut',
  unavailable: 'skills.publish.check.unavailable',
} as const satisfies Record<SkillSourceCheckFailure, TKey>
const CHECK_FAILURE_ID = 'skill-source-check-failure'

type PublishTab = 'github' | 'local' | 'ai'
type PublishFetcher = FetcherWithComponents<SkillPublishReply>
type FoundSource = Extract<SkillSourceCheck, { ok: true }>
type SourceCheck = {
  source: string
  answer: SkillSourceCheck | SkillSourceCheckFailure | 'checking'
  fromPost: boolean
}
type ShownCheck = SourceCheck['answer'] | null
type CheckFocus = 'field' | 'found' | 'failure'

const footerClassName =
  'bg-muted sticky -bottom-4 flex-row flex-wrap items-center justify-between'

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
    !(event.relatedTarget instanceof HTMLButtonElement)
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
        className="max-h-dvh overflow-y-auto sm:max-w-xl"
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
  const { lastResult, outcome, formProps } = useSettingsFormResult(
    publish.data,
    pending,
  )
  const sourceCheck = useSourceCheck()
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

  return (
    <publish.Form
      method="post"
      action="/skills"
      className="flex flex-col gap-5"
      {...formProps(form.props)}
      aria-busy={pending || waiting || undefined}
    >
      <input type="hidden" name="intent" value={SKILL_PUBLISH_INTENT} />
      <SourceField
        field={fields.source}
        readOnly={pending || waiting}
        focusRef={focus === 'field' ? focusNode : undefined}
      />
      <CheckAnnouncement summary={announcement} />
      {typed.trim() === '' ? (
        <StarterPicker
          onPick={(url) => {
            intent.update({ name: SOURCE_FIELD, value: url })
            sourceInput()?.focus()
          }}
        />
      ) : (
        <SourceStatus
          shown={shown}
          focus={focus}
          onRetry={() => {
            sourceInput()?.focus()
            intent.check(SOURCE_FIELD)
          }}
        />
      )}
      {found ? (
        <PublishOptions
          key={current}
          found={found}
          follow={fields.follow}
          projectId={fields.projectId}
          disabled={pending}
        />
      ) : null}
      {outcome ? <PublishRefusal code={outcome.code} /> : null}
      <PublishFooter
        busy={pending ? 'posting' : waiting ? 'checking' : null}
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
      if (check?.fromPost) setCheck({ ...check, fromPost: false })
    },
    view(source: string | undefined) {
      const shown = check && check.source === source ? check.answer : null
      const fromPost = check?.fromPost === true
      return {
        shown,
        found: typeof shown === 'object' && shown?.ok ? shown : null,
        waiting: fromPost && shown === 'checking',
        focus: fromPost ? checkFocus(shown) : null,
        announcement: fromPost ? null : checkSummary(shown),
      }
    },
  }
}

function SourceField({
  field,
  readOnly,
  focusRef,
}: {
  field: FieldMetadata<string, TKey[]>
  readOnly: boolean
  focusRef: Ref<HTMLInputElement> | undefined
}) {
  const { t } = useT()
  const error = field.errors?.[0]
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
        aria-invalid={field.ariaInvalid}
        aria-describedby={
          error
            ? `${field.errorId} ${field.descriptionId}`
            : field.descriptionId
        }
        className="font-mono text-xs"
      />
      {error ? (
        <FieldError id={field.errorId} announce={false}>
          {t(error)}
        </FieldError>
      ) : null}
      <p
        id={field.descriptionId}
        className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
      >
        {t('skills.publish.github.help')}
      </p>
    </Field>
  )
}

function SourceStatus({
  shown,
  focus,
  onRetry,
}: {
  shown: ShownCheck
  focus: CheckFocus | null
  onRetry: () => void
}) {
  return (
    <>
      {shown === 'checking' ? <CheckingStatus /> : null}
      {typeof shown === 'object' && shown?.ok ? (
        <FoundSkill
          skill={shown.skill}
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

function CheckAnnouncement({ summary }: { summary: TKey | null }) {
  const { t } = useT()
  return (
    <p role="status" className="sr-only">
      {summary ? t(summary) : null}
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
  ['follow', 'skills.publish.follow.on', 'skills.publish.follow.onHelp'],
  ['pin', 'skills.publish.follow.off', 'skills.publish.follow.offHelp'],
] as const

function PublishOptions({
  found,
  follow,
  projectId,
  disabled,
}: {
  found: FoundSource
  follow: FieldMetadata<string, TKey[]>
  projectId: FieldMetadata<string, TKey[]>
  disabled: boolean
}) {
  const { t } = useT()
  return (
    <>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="text-foreground mb-2 p-0 text-sm font-medium">
          {t('skills.publish.follow.legend')}
        </legend>
        <RadioGroup
          name={follow.name}
          defaultValue={found.followsByDefault ? 'follow' : 'pin'}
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
      <AudienceField
        field={projectId}
        projects={found.projects}
        disabled={disabled}
      />
    </>
  )
}

function AudienceField({
  field,
  projects,
  disabled,
}: {
  field: FieldMetadata<string, TKey[]>
  projects: FoundSource['projects']
  disabled: boolean
}) {
  const { t } = useT()
  const id = useId()
  const control = useControl<string>({
    defaultValue: '',
    onFocus: () => document.getElementById(id)?.focus(),
  })
  const audience = control.value || ONLY_ME
  const project = projects.find((choice) => choice.id === audience)
  const error = field.errors?.[0]
  return (
    <Field data-invalid={error ? true : undefined}>
      <BaseControl name={field.name} defaultValue="" ref={control.register} />
      <FieldLabel htmlFor={id}>{t('skills.publish.audience.label')}</FieldLabel>
      <Select
        value={audience}
        onValueChange={(value) =>
          control.change(value === ONLY_ME ? '' : value)
        }
        disabled={disabled}
      >
        <SelectTrigger
          id={id}
          className="w-full max-w-sm"
          aria-invalid={field.ariaInvalid}
          aria-describedby={
            error
              ? `${field.errorId} ${field.descriptionId}`
              : field.descriptionId
          }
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
  review,
  onCancel,
}: {
  busy: 'posting' | 'checking' | null
  review: { name: string; value: string } | undefined
  onCancel: () => void
}) {
  const { t } = useT()
  const posting = busy === 'posting'
  return (
    <DialogFooter className={footerClassName}>
      <Link to="/skills/about" className={`${skillLinkClassName} text-sm`}>
        {t('skills.aboutLink')}
      </Link>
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
        <SubmitButton
          label={t('skills.publish.submit')}
          pendingLabel={t(
            posting ? 'skills.publish.submitting' : 'skills.publish.checking',
          )}
          pending={busy !== null}
          className="max-sm:min-h-11"
          {...review}
        />
      </div>
    </DialogFooter>
  )
}

function FoundSkill({
  skill,
  headingRef,
}: {
  skill: FoundSource['skill']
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
        className={cn(
          'text-success m-0 mb-3 flex items-center gap-1.5 text-sm font-semibold',
          focusReturnTargetClassName,
        )}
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
        <Button type="button" variant="outline" className="max-sm:min-h-11">
          {t('skills.publish.close')}
        </Button>
      </DialogClose>
    </DialogFooter>
  )
}
