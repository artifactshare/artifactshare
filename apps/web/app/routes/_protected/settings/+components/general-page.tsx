import { useSettingsEntryChangeIgnoringReplace } from '~/hooks/use-settings-entry-change-ignoring-replace'
import { Link, useActionData, useFetcher, useOutletContext } from 'react-router'
import type { action } from '../_content/general'
import { SettingsBanner, StatusBanner } from './settings-banner'
import { TeamUser } from './team-user'
import type { SettingsLayoutContext } from '../_layout'
import { InlineFields } from '~/components/form/inline-fields'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { Button } from '~/components/ui/button'
import { Field, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { withLang } from '~/lib/connect-link'
import {
  WORKSPACE_NAME_MAX_LENGTH,
  displayName,
  type TeamMember,
  type WorkspaceMemberRole,
} from '~/lib/team-management'

export const NO_DEFAULT_SKILL = 'none'

export interface GeneralLoaderData {
  owner: TeamMember | null
  skills?: {
    choices: Array<{ id: string; name: string; description: string }>
    defaultSkillId: string | null
    followSources: boolean
  } | null
}

export default function GeneralPage({
  loaderData,
}: {
  loaderData: GeneralLoaderData
}) {
  const shell = useOutletContext<SettingsLayoutContext>()
  const fetcher = useFetcher<typeof action>()
  useSettingsEntryChangeIgnoringReplace(fetcher.reset)
  // A submission made before hydration arrives as the route's action data.
  const nativeResult = useActionData<typeof action>()
  const result = fetcher.data ?? nativeResult
  const { t } = useT()
  const canManage = shell.currentUserIsAdmin
  return (
    <SettingsPage>
      {fetcher.state !== 'submitting' &&
        result?.ok &&
        result.intent !== 'update-skill-settings' && (
          <StatusBanner status={result.code} />
        )}
      <WorkspaceNameSection
        fetcher={fetcher}
        result={result}
        name={shell.workspace.name}
        canManage={canManage}
      />
      <SettingsSection title={t('team.members.owner')}>
        {loaderData.owner ? (
          <TeamUser
            wrapOnPhone
            name={displayName(loaderData.owner)}
            email={loaderData.owner.email}
          />
        ) : null}
      </SettingsSection>
      {loaderData.skills ? (
        <SkillSettingsSection
          skills={loaderData.skills}
          canManage={canManage}
        />
      ) : null}
      {canManage ? <RoleGuideSection role={shell.currentUserRole} /> : null}
    </SettingsPage>
  )
}

function WorkspaceNameSection({
  fetcher,
  result,
  name,
  canManage,
}: {
  fetcher: ReturnType<typeof useFetcher<typeof action>>
  result: ReturnType<typeof useActionData<typeof action>>
  name: string
  canManage: boolean
}) {
  const { t } = useT()
  const guidanceId = canManage ? undefined : 'name-guidance'
  const pending = fetcher.state !== 'idle'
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
        className="flex flex-col gap-[var(--spacing-2)]"
      >
        {!pending && result && !result.ok && (
          <StatusBanner status={result.code} />
        )}
        <input type="hidden" name="intent" value="update-workspace-name" />
        <InlineFields>
          <Field key={name} className="min-w-0">
            <FieldLabel htmlFor="workspace-name" className="sr-only">
              {t('team.workspace.name.label')}
            </FieldLabel>
            <Input
              id="workspace-name"
              name="workspaceName"
              type="text"
              defaultValue={name}
              maxLength={WORKSPACE_NAME_MAX_LENGTH}
              disabled={!canManage || pending}
              aria-describedby={guidanceId}
              required
            />
          </Field>
          <Button
            size="sm"
            type="submit"
            disabled={!canManage || pending}
            aria-describedby={guidanceId}
          >
            {t('team.workspace.name.save')}
          </Button>
        </InlineFields>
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

function SkillSettingsSection({
  skills,
  canManage,
}: {
  skills: NonNullable<GeneralLoaderData['skills']>
  canManage: boolean
}) {
  const { t } = useT()
  return (
    <SettingsSection
      id="skills"
      title={t('settings.skills.title')}
      description={t('settings.skills.body')}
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

function skillSettingsResultKey(result: { ok: boolean; code: string }): TKey {
  if (result.ok) return 'settings.skills.saved'
  if (result.code === 'forbidden') return 'settings.skills.forbidden'
  if (result.code === 'skill-not-shared-with-workspace')
    return 'settings.skills.notShared'
  return 'settings.skills.failed'
}

function SkillSettingsForm({
  skills,
}: {
  skills: NonNullable<GeneralLoaderData['skills']>
}) {
  const { t } = useT()
  const fetcher = useFetcher<typeof action>()
  const pending = fetcher.state !== 'idle'
  const result = pending ? undefined : fetcher.data
  return (
    <fetcher.Form method="post" className="flex flex-col gap-4">
      {result ? (
        <SettingsBanner kind={result.ok ? 'success' : 'error'}>
          {t(skillSettingsResultKey(result))}
        </SettingsBanner>
      ) : null}
      <input type="hidden" name="intent" value="update-skill-settings" />
      <Field className="min-w-0">
        <FieldLabel htmlFor="workspace-default-skill">
          {t('settings.skills.default')}
        </FieldLabel>
        <Select
          name="defaultSkillId"
          defaultValue={skills.defaultSkillId ?? NO_DEFAULT_SKILL}
          disabled={pending}
        >
          <SelectTrigger
            id="workspace-default-skill"
            className="w-full max-w-sm"
            aria-describedby="workspace-default-skill-help"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_DEFAULT_SKILL}>
              {t('settings.skills.none')}
            </SelectItem>
            {skills.choices.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {choice.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p
          id="workspace-default-skill-help"
          className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
        >
          {t('settings.skills.defaultHelp')}
        </p>
      </Field>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="text-foreground mb-2 p-0 text-sm font-medium">
          {t('settings.skills.follow')}
        </legend>
        <RadioGroup
          name="followSources"
          defaultValue={skills.followSources ? 'on' : 'off'}
          disabled={pending}
          aria-describedby="follow-sources-help"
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
        <p
          id="follow-sources-help"
          className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
        >
          {t('settings.skills.followHelp')}
        </p>
      </fieldset>
      <div>
        <Button size="sm" type="submit" disabled={pending}>
          {t('settings.skills.save')}
        </Button>
      </div>
    </fetcher.Form>
  )
}

function SkillSettingsSummary({
  skills,
}: {
  skills: NonNullable<GeneralLoaderData['skills']>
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
        <dd className="text-foreground m-0">
          {current?.name ?? t('settings.skills.none')}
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
