import { Link, useFetcher, useOutletContext } from 'react-router'
import type { clientAction } from '../_content/workspace-skills'
import type { SettingsLayoutContext } from '../_layout'
import { useSettingsFormResult } from '../+lib/settings-form-result'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { SavedStatus } from './settings-banner'
import { SkillSelect } from './skill-select'
import { OfficialSkillBadge } from '~/components/app/official-skill-badge'
import { FormProblem } from '~/components/form/form-problem'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { SubmitButton } from '~/components/form/submit-button'
import { Field, FieldError, FieldLabel } from '@artifactshare/ui/field'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useT } from '~/hooks/use-t'
import { NO_SKILL, workspaceSkillsFormSchema } from '~/lib/default-skill-form'
import { useForm } from '~/lib/forms'
import { shownSkillTitle, type SkillStarterId } from '~/lib/skill-starters'

export interface WorkspaceSkillsLoaderData {
  choices: Array<{
    id: string
    title: string
    description: string
    official?: SkillStarterId | null
  }>
  defaultSkillId: string | null
  followSources: boolean
  fallbackCount: number
}

export default function WorkspaceSkillsPage({
  loaderData,
}: {
  loaderData: WorkspaceSkillsLoaderData
}) {
  const shell = useOutletContext<SettingsLayoutContext>()
  return (
    <SettingsPage>
      <SkillSettingsSection
        skills={loaderData}
        canManage={shell.currentUserIsAdmin}
      />
    </SettingsPage>
  )
}

function SkillSettingsSection({
  skills,
  canManage,
}: {
  skills: WorkspaceSkillsLoaderData
  canManage: boolean
}) {
  const { t } = useT()
  return (
    <SettingsSection
      description={
        <Link to="/settings/skills" className={inlineLinkClassName}>
          {t('settings.skills.mineLink')}
        </Link>
      }
      readOnlyGuidance={canManage ? undefined : t('settings.skills.readOnly')}
    >
      {canManage ? (
        <SkillSettingsForm skills={skills} />
      ) : (
        <SkillSettingsSummary skills={skills} />
      )}
    </SettingsSection>
  )
}

function SkillSettingsForm({ skills }: { skills: WorkspaceSkillsLoaderData }) {
  const { t, tPlural } = useT()
  const fetcher = useFetcher<typeof clientAction>()
  const pending = fetcher.state !== 'idle'
  const { lastResult, outcome, formProps } = useSettingsFormResult(
    fetcher.data,
    pending,
  )
  const { form, fields } = useForm(workspaceSkillsFormSchema, {
    lastResult,
    defaultValue: {
      defaultSkillId: skills.defaultSkillId ?? NO_SKILL,
      followSources: skills.followSources ? 'on' : 'off',
    },
  })
  const field = fields.defaultSkillId
  const error = field.errors?.[0]
  const problem = useResultProblem(lastResult)
  const formError = problem.text
  return (
    <fetcher.Form
      method="post"
      defaultShouldRevalidate
      {...formProps(form.props)}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="intent" value="update-skill-settings" />
      <Field className="min-w-0" data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor="workspace-default-skill">
          {t('settings.skills.default')}
        </FieldLabel>
        <SkillSelect
          id="workspace-default-skill"
          name={field.name}
          defaultValue={field.defaultValue}
          choices={skills.choices.map((choice) => ({
            id: choice.id,
            title: shownSkillTitle(t, choice),
            official: choice.official,
          }))}
          noneLabel={t('settings.skills.none')}
          pending={pending}
          invalid={error !== undefined}
          describedBy={
            error
              ? `${field.errorId} workspace-default-skill-help`
              : 'workspace-default-skill-help'
          }
        />
        {error ? (
          <FieldError id={field.errorId} announce={false}>
            {t(error)}
          </FieldError>
        ) : null}
        <div
          id="workspace-default-skill-help"
          className="text-muted-foreground flex flex-col gap-1 text-xs leading-5"
        >
          <p className="m-0">{t('settings.skills.defaultHelp')}</p>
          <p className="m-0">
            {tPlural('settings.skills.fallbackCount', skills.fallbackCount)}
          </p>
        </div>
      </Field>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="text-foreground mb-2 p-0 text-sm font-medium">
          {t('settings.skills.follow')}
        </legend>
        <RadioGroup
          name={fields.followSources.name}
          defaultValue={fields.followSources.defaultValue}
          disabled={pending}
        >
          {(['on', 'off'] as const).map((value) => (
            <label
              key={value}
              className="text-foreground flex min-h-8 cursor-pointer items-start gap-2 text-sm"
            >
              <RadioGroupItem value={value} className="mt-0.5" />
              <span className="text-pretty">
                {t(
                  value === 'on'
                    ? 'settings.skills.followOn'
                    : 'settings.skills.followOff',
                )}
              </span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>
      <div className="gap-inline flex flex-wrap items-center">
        <SubmitButton
          ref={problem.targetRef}
          announcement={problem.announcement}
          size="sm"
          label={t('settings.skills.save')}
          pendingLabel={t('settings.saving')}
          pending={pending}
          aria-describedby={formError ? form.errorId : undefined}
          className="max-sm:min-h-11"
        />
        {outcome?.ok ? <SavedStatus /> : null}
      </div>
      {formError ? (
        <FormProblem ref={problem.messageRef} id={form.errorId}>
          {formError}
        </FormProblem>
      ) : null}
      {outcome && !outcome.ok ? (
        <NoticeBanner kind="error">
          {t(
            outcome.code === 'forbidden'
              ? 'settings.skills.forbidden'
              : 'settings.skills.failed',
          )}
        </NoticeBanner>
      ) : null}
    </fetcher.Form>
  )
}

function SkillSettingsSummary({
  skills,
}: {
  skills: WorkspaceSkillsLoaderData
}) {
  const { t } = useT()
  const current = skills.choices.find(
    (choice) => choice.id === skills.defaultSkillId,
  )
  return (
    <dl className="m-0 flex flex-col gap-3 text-sm">
      <div className="flex flex-col gap-0.5">
        <dt className="text-muted-foreground text-xs">
          {t('settings.skills.default')}
        </dt>
        <dd className="text-foreground m-0 flex flex-wrap items-center gap-2">
          {current ? shownSkillTitle(t, current) : t('settings.skills.none')}
          {current?.official ? <OfficialSkillBadge /> : null}
        </dd>
      </div>
      <div className="flex flex-col gap-0.5">
        <dt className="text-muted-foreground text-xs">
          {t('settings.skills.follow')}
        </dt>
        <dd className="text-foreground m-0 text-pretty">
          {t(
            skills.followSources
              ? 'settings.skills.followOn'
              : 'settings.skills.followOff',
          )}
        </dd>
      </div>
    </dl>
  )
}
