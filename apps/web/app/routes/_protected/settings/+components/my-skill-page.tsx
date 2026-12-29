import { CheckIcon, StackIcon, UserIcon } from '@phosphor-icons/react'
import { Link, useFetcher } from 'react-router'
import type { clientAction } from '../_content/skills'
import { useSettingsFormResult } from '../+lib/settings-form-result'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { SavedStatus } from './settings-banner'
import { SkillSelect } from './skill-select'
import { OfficialSkillBadge } from '~/components/app/official-skill-badge'
import { FormProblem } from '~/components/form/form-problem'
import { InlineFields } from '~/components/form/inline-fields'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { SubmitButton } from '~/components/form/submit-button'
import { Button } from '@artifactshare/ui/button'
import { Field, FieldError, FieldLabel } from '@artifactshare/ui/field'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@artifactshare/ui/table'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { mySkillFormSchema, NO_SKILL } from '~/lib/default-skill-form'
import { stringValue } from '~/lib/form'
import { useForm } from '~/lib/forms'
import { showcaseUrl } from '~/routes/_protected/+lib/skill-starters'
import {
  shownSkillTitle,
  skillStarter,
  type SkillStarterId,
} from '~/lib/skill-starters'
import type {
  SkillDefaultLevel,
  SkillRef,
} from '~/services/skill/skill-default-chain.server'

type Destination = {
  project: { id: string; name: string } | null
  skill: SkillRef | null
  level: SkillDefaultLevel | null
}

type OfficialSkill = {
  value: SkillStarterId
  title: TKey
  description: TKey
  canChoose: boolean
  added: boolean
}

export interface MySkillLoaderData {
  choices: SkillRef[]
  officials: OfficialSkill[]
  selected: string
  workspace: SkillRef | null
  destinations: Destination[]
}

const LEVEL_LABELS: Record<SkillDefaultLevel, TKey> = {
  project: 'settings.mySkill.level.project',
  user: 'settings.mySkill.level.user',
  workspace: 'settings.mySkill.level.workspace',
}

export default function MySkillPage({
  loaderData,
}: {
  loaderData: MySkillLoaderData
}) {
  const { t } = useT()
  return (
    <SettingsPage>
      <SettingsSection
        description={
          <Link to="/skills" className={inlineLinkClassName}>
            {t('settings.mySkill.catalog')}
          </Link>
        }
      >
        <MySkillForm
          choices={loaderData.choices}
          officials={loaderData.officials}
          selected={loaderData.selected}
          workspace={loaderData.workspace}
        />
      </SettingsSection>
      <DestinationsSection destinations={loaderData.destinations} />
    </SettingsPage>
  )
}

function MySkillForm({
  choices,
  officials,
  selected,
  workspace,
}: Pick<
  MySkillLoaderData,
  'choices' | 'officials' | 'selected' | 'workspace'
>) {
  const { t } = useT()
  const fetcher = useFetcher<typeof clientAction>()
  const pending = fetcher.state !== 'idle'
  const { lastResult, outcome, formProps } = useSettingsFormResult(
    fetcher.data,
    pending,
  )
  const { form, fields, intent } = useForm(mySkillFormSchema, {
    lastResult,
    defaultValue: { skillId: selected },
  })
  const field = fields.skillId
  const error = field.errors?.[0]
  const problem = useResultProblem(lastResult)
  const formError = problem.text
  const choosing = officialInFlight(fetcher.formData, field.name, officials)
  return (
    <fetcher.Form
      method="post"
      defaultShouldRevalidate
      {...formProps(form.props)}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="intent" value="set-my-default-skill" />
      <FieldLabel
        htmlFor="my-default-skill"
        className={error ? 'text-destructive' : undefined}
      >
        {t('settings.mySkill.label')}
      </FieldLabel>
      <InlineFields>
        <Field
          className="max-w-sm min-w-0"
          data-invalid={error ? true : undefined}
        >
          <SkillSelect
            id="my-default-skill"
            name={field.name}
            defaultValue={field.defaultValue}
            choices={choices}
            officials={officials.map((official) => ({
              id: official.value,
              title: t(official.title),
            }))}
            noneLabel={t('settings.mySkill.none')}
            pending={pending}
            invalid={error !== undefined}
            describedBy={
              error
                ? `${field.errorId} my-default-skill-help`
                : 'my-default-skill-help'
            }
          />
          {error ? (
            <FieldError id={field.errorId} announce={false}>
              {t(error)}
            </FieldError>
          ) : null}
          <p
            id="my-default-skill-help"
            className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
          >
            {workspace
              ? t('settings.mySkill.noneHelp', {
                  title: shownSkillTitle(t, workspace),
                })
              : t('settings.mySkill.noneHelpEmpty')}
          </p>
        </Field>
        <SubmitButton
          ref={problem.targetRef}
          announcement={problem.announcement}
          size="sm"
          label={t('settings.mySkill.save')}
          pendingLabel={t('settings.saving')}
          pending={pending && choosing === null}
          aria-disabled={pending || undefined}
          aria-describedby={formError ? form.errorId : undefined}
          className="aria-disabled:not-aria-busy:opacity-50 max-sm:min-h-11"
        />
        {outcome?.ok ? <SavedStatus /> : null}
      </InlineFields>
      {formError ? (
        <FormProblem ref={problem.messageRef} id={form.errorId}>
          {formError}
        </FormProblem>
      ) : null}
      {outcome && !outcome.ok ? (
        <NoticeBanner kind="error">
          {t('settings.mySkill.error.failed')}
        </NoticeBanner>
      ) : null}
      {officials.length > 0 ? (
        <OfficialSkills
          officials={officials}
          current={selected}
          disabled={pending}
          choosing={choosing}
          onChoose={(value) => {
            intent.update({ name: field.name, value })
            void fetcher.submit(
              { intent: 'set-my-default-skill', [field.name]: value },
              { method: 'post' },
            )
          }}
        />
      ) : null}
    </fetcher.Form>
  )
}

function OfficialSkills({
  officials,
  current,
  disabled,
  choosing,
  onChoose,
}: {
  officials: OfficialSkill[]
  current: string
  disabled: boolean
  choosing: string | null
  onChoose: (value: string) => void
}) {
  const { t, locale } = useT()
  return (
    <section aria-labelledby="official-skills-title" className="mt-6">
      <h3 id="official-skills-title" className="m-0 text-sm font-semibold">
        {t('settings.skills.officials')}
      </h3>
      <p className="text-muted-foreground m-0 mt-1 text-xs leading-5 text-pretty">
        {t('settings.mySkill.officialHelp')}
      </p>
      <ul className="m-0 mt-3 grid list-none gap-3 p-0 sm:grid-cols-3">
        {officials.map((official) => {
          const title = t(official.title)
          const sample = showcaseUrl(official.value, locale)
          return (
            <li
              key={official.value}
              className="border-border bg-card flex min-w-0 flex-col overflow-hidden rounded-lg border"
            >
              <a
                href={sample}
                target="_blank"
                rel="noopener"
                tabIndex={-1}
                aria-hidden="true"
                className="border-border bg-muted block border-b"
              >
                <img
                  src={skillStarter(official.value).preview[locale]}
                  alt=""
                  width={720}
                  height={450}
                  loading="lazy"
                  className="block h-auto w-full"
                />
              </a>
              <div className="flex flex-1 flex-col gap-1 p-3">
                <strong className="text-sm font-semibold">{title}</strong>
                <p className="text-muted-foreground m-0 text-xs leading-5 text-pretty">
                  {t(official.description)}
                </p>
                <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-2">
                  {official.value === current ? (
                    <span className="text-muted-foreground inline-flex min-h-7 items-center gap-1 text-xs font-medium max-sm:min-h-11">
                      <CheckIcon size={14} weight="bold" aria-hidden="true" />
                      {t('settings.mySkill.officialCurrent')}
                    </span>
                  ) : official.canChoose ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-disabled={disabled || undefined}
                      aria-label={t('settings.mySkill.officialChooseNamed', {
                        title,
                      })}
                      className="aria-disabled:not-aria-busy:cursor-not-allowed aria-disabled:not-aria-busy:opacity-50 max-sm:min-h-11"
                      pending={choosing === official.value}
                      pendingLabel={t(
                        official.added
                          ? 'settings.saving'
                          : 'settings.mySkill.officialAdding',
                      )}
                      onClick={
                        disabled ? undefined : () => onChoose(official.value)
                      }
                    >
                      {t('settings.mySkill.officialChoose')}
                    </Button>
                  ) : (
                    <p className="text-muted-foreground m-0 w-full text-xs leading-5 text-pretty">
                      {t('settings.mySkill.error.officialNotAllowed')}
                    </p>
                  )}
                  <a
                    href={sample}
                    target="_blank"
                    rel="noopener"
                    aria-label={t('settings.mySkill.officialSample', { title })}
                    className={`${inlineLinkClassName} text-xs`}
                  >
                    {t('settings.mySkill.officialSampleLink')}
                  </a>
                </div>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function DestinationsSection({
  destinations,
}: {
  destinations: Destination[]
}) {
  const { t } = useT()
  return (
    <SettingsSection
      headingId="skill-destinations-title"
      title={t('settings.mySkill.destinations.title')}
    >
      <Table aria-labelledby="skill-destinations-title">
        <TableHeader>
          <TableRow>
            <TableHead>{t('settings.mySkill.destinations.where')}</TableHead>
            <TableHead>{t('settings.mySkill.destinations.skill')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {destinations.map((destination) => (
            <DestinationRow
              key={destination.project?.id ?? NO_SKILL}
              destination={destination}
            />
          ))}
        </TableBody>
      </Table>
    </SettingsSection>
  )
}

function DestinationRow({ destination }: { destination: Destination }) {
  const { t } = useT()
  const { project, skill, level } = destination
  const Icon = project ? StackIcon : UserIcon
  return (
    <TableRow>
      <TableCell className="align-top whitespace-normal">
        <span className="inline-flex min-w-0 items-start gap-2 text-sm">
          <Icon
            size={16}
            aria-hidden="true"
            className="text-muted-foreground mt-0.5 shrink-0"
          />
          {project ? (
            <Link
              to={`/projects/${project.id}`}
              className={`${inlineLinkClassName} min-w-0 [overflow-wrap:anywhere]`}
            >
              {project.name}
            </Link>
          ) : (
            <span>{t('settings.mySkill.destinations.noProject')}</span>
          )}
        </span>
      </TableCell>
      <TableCell className="align-top whitespace-normal">
        <span className="flex min-w-0 flex-col gap-0.5">
          {skill ? (
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <Link
                to={`/skills/${skill.id}`}
                className={`${inlineLinkClassName} min-w-0 text-sm font-semibold [overflow-wrap:anywhere]`}
              >
                {shownSkillTitle(t, skill)}
              </Link>
              {skill.official ? <OfficialSkillBadge /> : null}
            </span>
          ) : (
            <span className="text-muted-foreground text-sm">
              {t('settings.mySkill.none')}
            </span>
          )}
          <span className="text-muted-foreground text-xs">
            {level ? t(LEVEL_LABELS[level]) : t('settings.mySkill.level.none')}
          </span>
        </span>
      </TableCell>
    </TableRow>
  )
}

function officialInFlight(
  formData: FormData | undefined,
  name: string,
  officials: MySkillLoaderData['officials'],
) {
  const value = stringValue(formData?.get(name) ?? null)
  return officials.some((official) => official.value === value) ? value : null
}
