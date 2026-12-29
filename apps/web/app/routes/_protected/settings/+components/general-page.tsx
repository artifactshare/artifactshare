import { useSettingsEntryChangeIgnoringReplace } from '~/hooks/use-settings-entry-change-ignoring-replace'
import { Link, useActionData, useFetcher, useOutletContext } from 'react-router'
import type { clientAction } from '../_content/general'
import { useSettingsFormResult } from '../+lib/settings-form-result'
import { SavedStatus, StatusBanner } from './settings-banner'
import { TeamUser } from './team-user'
import type { SettingsLayoutContext } from '../_layout'
import { FormProblem } from '~/components/form/form-problem'
import { InlineFields } from '~/components/form/inline-fields'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { SubmitButton } from '~/components/form/submit-button'
import { Field, FieldError, FieldLabel } from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useT } from '~/hooks/use-t'
import { withLang } from '~/lib/connect-link'
import { describedBy } from '~/lib/described-by'
import { useForm } from '~/lib/forms'
import {
  WORKSPACE_NAME_MAX_LENGTH,
  displayName,
  type TeamMember,
  type WorkspaceMemberRole,
} from '~/lib/team-management'
import { workspaceNameFormSchema } from '~/lib/workspace-name-form'

export interface GeneralLoaderData {
  owner: TeamMember | null
}

export default function GeneralPage({
  loaderData,
}: {
  loaderData: GeneralLoaderData
}) {
  const shell = useOutletContext<SettingsLayoutContext>()
  const { t } = useT()
  const canManage = shell.currentUserIsAdmin
  return (
    <SettingsPage>
      <WorkspaceNameSection name={shell.workspace.name} canManage={canManage} />
      <SettingsSection title={t('team.members.owner')}>
        {loaderData.owner ? (
          <TeamUser
            wrapOnPhone
            name={displayName(loaderData.owner)}
            email={loaderData.owner.email}
          />
        ) : null}
      </SettingsSection>
      {canManage ? <RoleGuideSection role={shell.currentUserRole} /> : null}
    </SettingsPage>
  )
}

function WorkspaceNameSection({
  name,
  canManage,
}: {
  name: string
  canManage: boolean
}) {
  const { t } = useT()
  const fetcher = useFetcher<typeof clientAction>()
  useSettingsEntryChangeIgnoringReplace(fetcher.reset)
  // A submission made before hydration arrives as the route's action data.
  const nativeResult = useActionData<typeof clientAction>()
  const pending = fetcher.state !== 'idle'
  const { lastResult, outcome, formProps } = useSettingsFormResult(
    fetcher.data ?? nativeResult,
    pending,
  )
  const { form, fields } = useForm(workspaceNameFormSchema, {
    key: name,
    lastResult,
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    defaultValue: { workspaceName: name },
  })
  const field = fields.workspaceName
  const error = field.errors?.[0]
  const problem = useResultProblem(lastResult)
  const formError = problem.text
  const guidanceId = canManage ? undefined : 'name-guidance'
  return (
    <SettingsSection
      title={t('team.workspace.name')}
      description={t('team.workspace.name.body')}
      guidanceId={guidanceId}
      readOnlyGuidance={
        canManage ? undefined : t('team.workspace.name.readOnly')
      }
    >
      <fetcher.Form
        method="post"
        {...formProps(form.props)}
        className="flex flex-col gap-[var(--spacing-2)]"
      >
        <input type="hidden" name="intent" value="update-workspace-name" />
        <InlineFields>
          <Field
            className="min-w-0 flex-1"
            data-invalid={error ? true : undefined}
          >
            <FieldLabel htmlFor="workspace-name" className="sr-only">
              {t('team.workspace.name.label')}
            </FieldLabel>
            <Input
              id="workspace-name"
              name={field.name}
              type="text"
              defaultValue={field.defaultValue}
              maxLength={WORKSPACE_NAME_MAX_LENGTH}
              disabled={!canManage}
              readOnly={pending}
              required
              aria-invalid={field.ariaInvalid}
              aria-describedby={field.ariaDescribedBy ?? guidanceId}
            />
            {error ? (
              <FieldError id={field.errorId} announce={false}>
                {t(error)}
              </FieldError>
            ) : null}
          </Field>
          <SubmitButton
            ref={problem.targetRef}
            announcement={problem.announcement}
            size="sm"
            label={t('team.workspace.name.save')}
            pendingLabel={t('settings.saving')}
            pending={pending}
            disabled={!canManage}
            aria-describedby={describedBy(
              guidanceId,
              formError && form.errorId,
            )}
            className="max-sm:min-h-11"
          />
        </InlineFields>
        {formError ? (
          <FormProblem ref={problem.messageRef} id={form.errorId}>
            {formError}
          </FormProblem>
        ) : null}
        {outcome?.ok ? <SavedStatus /> : null}
        {outcome && !outcome.ok ? <StatusBanner status={outcome.code} /> : null}
      </fetcher.Form>
    </SettingsSection>
  )
}

function RoleGuideSection({ role }: { role: WorkspaceMemberRole }) {
  const { locale, t } = useT()
  return (
    <SettingsSection
      title={t('team.guides.title')}
      description={t('team.guides.body')}
    >
      <div className="flex flex-col gap-1 text-sm">
        <Link
          className={inlineLinkClassName}
          to={withLang('/guides/workspace-admin', locale)}
        >
          {role === 'admin'
            ? t('team.guides.admin.primary')
            : t('team.guides.admin')}
        </Link>
        <Link
          className={inlineLinkClassName}
          to={withLang('/guides/workspace-owner', locale)}
        >
          {role === 'admin'
            ? t('team.guides.owner.reference')
            : t('team.guides.owner')}
        </Link>
      </div>
    </SettingsSection>
  )
}
