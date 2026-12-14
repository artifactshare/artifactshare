import { StackIcon, UserIcon } from '@phosphor-icons/react'
import { Link, useFetcher } from 'react-router'
import type { clientAction } from '../_content/skills'
import { useSettingsFormResult } from '../+lib/settings-form-result'
import { SavedStatus, SettingsBanner } from './settings-banner'
import { SkillSelect } from './skill-select'
import { FormProblem } from '~/components/form/form-problem'
import { InlineFields } from '~/components/form/inline-fields'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { SubmitButton } from '~/components/form/submit-button'
import { Field, FieldError, FieldLabel } from '~/components/ui/field'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { mySkillFormSchema, NO_SKILL } from '~/lib/default-skill-form'
import { useForm } from '~/lib/forms'
import type {
  SkillDefaultLevel,
  SkillRef,
} from '~/services/skill/skill-default-chain.server'

type Destination = {
  project: { id: string; name: string } | null
  skill: SkillRef | null
  level: SkillDefaultLevel | null
}

export interface MySkillLoaderData {
  choices: SkillRef[]
  officials: Array<{ value: string; title: TKey; added: boolean }>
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
  const { form, fields } = useForm(mySkillFormSchema, {
    lastResult,
    defaultValue: { skillId: selected },
  })
  const field = fields.skillId
  const error = field.errors?.[0]
  const problem = useResultProblem(lastResult)
  const formError = problem.text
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
              ? t('settings.mySkill.noneHelp', { title: workspace.title })
              : t('settings.mySkill.noneHelpEmpty')}
            {officials.some((official) => !official.added) ? (
              <span className="block">
                {t('settings.mySkill.officialHelp')}
              </span>
            ) : null}
          </p>
        </Field>
        <SubmitButton
          ref={problem.targetRef}
          announcement={problem.announcement}
          size="sm"
          label={t('settings.mySkill.save')}
          pendingLabel={t('settings.saving')}
          pending={pending}
          aria-describedby={formError ? form.errorId : undefined}
          className="max-sm:min-h-11"
        />
        {outcome?.ok ? <SavedStatus /> : null}
      </InlineFields>
      {formError ? (
        <FormProblem ref={problem.messageRef} id={form.errorId}>
          {formError}
        </FormProblem>
      ) : null}
      {outcome && !outcome.ok ? (
        <SettingsBanner kind="error">
          {t('settings.mySkill.error.failed')}
        </SettingsBanner>
      ) : null}
    </fetcher.Form>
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
            <Link
              to={`/skills/${skill.id}`}
              className={`${inlineLinkClassName} text-sm font-semibold [overflow-wrap:anywhere]`}
            >
              {skill.title}
            </Link>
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
