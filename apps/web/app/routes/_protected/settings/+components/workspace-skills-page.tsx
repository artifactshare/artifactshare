import { useState } from 'react'
import { Link, useFetcher, useOutletContext } from 'react-router'
import type { action } from '../_content/workspace-skills'
import type { SettingsLayoutContext } from '../_layout'
import { SettingsBanner } from './settings-banner'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { Button } from '~/components/ui/button'
import { Field, FieldLabel } from '~/components/ui/field'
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

export const NO_DEFAULT_SKILL = 'none'

export interface WorkspaceSkillsLoaderData {
  choices: Array<{ id: string; title: string; description: string }>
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
      title={t('settings.workspaceSkills')}
      description={
        <>
          {t('settings.skills.body')}{' '}
          <Link to="/settings/skills" className={inlineLinkClassName}>
            {t('settings.skills.mineLink')}
          </Link>
        </>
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

function skillSettingsResultKey(result: { ok: boolean; code: string }): TKey {
  if (result.ok) return 'settings.skills.saved'
  if (result.code === 'forbidden') return 'settings.skills.forbidden'
  if (result.code === 'skill-not-shared-with-workspace')
    return 'settings.skills.notShared'
  return 'settings.skills.failed'
}

function SkillSettingsForm({ skills }: { skills: WorkspaceSkillsLoaderData }) {
  const { t, tPlural } = useT()
  const fetcher = useFetcher<typeof action>()
  const pending = fetcher.state !== 'idle'
  const result = pending ? undefined : fetcher.data
  const [selected, setSelected] = useState(
    skills.defaultSkillId ?? NO_DEFAULT_SKILL,
  )
  const selectedName =
    skills.choices.find((choice) => choice.id === selected)?.title ??
    t('settings.skills.none')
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
          value={selected}
          onValueChange={setSelected}
          disabled={pending}
        >
          <SelectTrigger
            id="workspace-default-skill"
            className="w-full max-w-sm"
            aria-describedby="workspace-default-skill-help"
          >
            <SelectValue>{selectedName}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_DEFAULT_SKILL}>
              {t('settings.skills.none')}
            </SelectItem>
            {skills.choices.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {choice.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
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
        <dd className="text-foreground m-0">
          {current?.title ?? t('settings.skills.none')}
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
