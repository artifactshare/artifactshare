import { CheckIcon, StackIcon, UserIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Link, useFetcher } from 'react-router'
import type { action } from '../_content/skills'
import { SettingsBanner } from './settings-banner'
import { InlineFields } from '~/components/form/inline-fields'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { Button } from '~/components/ui/button'
import { Field, FieldLabel } from '~/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import type {
  SkillDefaultLevel,
  SkillRef,
} from '~/services/skill/skill-default-chain.server'

export const NO_SKILL = 'none'

type Destination = {
  project: { id: string; name: string } | null
  skill: SkillRef | null
  level: SkillDefaultLevel | null
}

export interface MySkillLoaderData {
  choices: SkillRef[]
  mine: SkillRef | null
  workspace: SkillRef | null
  destinations: Destination[]
}

const LEVEL_LABELS: Record<SkillDefaultLevel, TKey> = {
  project: 'settings.mySkill.level.project',
  user: 'settings.mySkill.level.user',
  workspace: 'settings.mySkill.level.workspace',
}

const ERROR_KEYS: Partial<Record<string, TKey>> = {
  'skill-not-found': 'settings.mySkill.error.notFound',
  'skill-not-in-workspace': 'settings.mySkill.error.notInWorkspace',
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
        title={t('settings.mySkill.title')}
        description={
          <>
            {t('settings.mySkill.body')}{' '}
            <Link to="/skills" className={inlineLinkClassName}>
              {t('settings.mySkill.catalog')}
            </Link>
          </>
        }
      >
        <MySkillForm
          choices={loaderData.choices}
          mine={loaderData.mine}
          workspace={loaderData.workspace}
        />
      </SettingsSection>
      <DestinationsSection destinations={loaderData.destinations} />
    </SettingsPage>
  )
}

function MySkillForm({
  choices,
  mine,
  workspace,
}: Pick<MySkillLoaderData, 'choices' | 'mine' | 'workspace'>) {
  const { t } = useT()
  const fetcher = useFetcher<typeof action>()
  const [selected, setSelected] = useState(mine?.id ?? NO_SKILL)
  const pending = fetcher.state !== 'idle'
  const result = pending ? undefined : fetcher.data
  const selectedTitle =
    selected === NO_SKILL
      ? t('settings.mySkill.none')
      : (choices.find((choice) => choice.id === selected)?.title ??
        t('settings.mySkill.none'))
  return (
    <fetcher.Form method="post" className="flex flex-col gap-2">
      <input type="hidden" name="intent" value="set-my-default-skill" />
      <Field className="min-w-0">
        <FieldLabel htmlFor="my-default-skill">
          {t('settings.mySkill.label')}
        </FieldLabel>
        <InlineFields>
          <Select
            name="skillId"
            value={selected}
            onValueChange={setSelected}
            disabled={pending}
          >
            <SelectTrigger
              id="my-default-skill"
              className="w-full max-w-sm"
              aria-describedby="my-default-skill-help"
            >
              <SelectValue>{selectedTitle}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_SKILL}>
                {t('settings.mySkill.none')}
              </SelectItem>
              {choices.map((choice) => (
                <SelectItem key={choice.id} value={choice.id}>
                  {choice.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" type="submit" disabled={pending}>
            {t('settings.mySkill.save')}
          </Button>
          {result?.ok ? (
            <span
              role="status"
              className="text-success inline-flex items-center gap-1 text-sm"
            >
              <CheckIcon size={14} aria-hidden="true" />
              {t('settings.mySkill.saved')}
            </span>
          ) : null}
        </InlineFields>
        <p
          id="my-default-skill-help"
          className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
        >
          {workspace
            ? t('settings.mySkill.noneHelp', { title: workspace.title })
            : t('settings.mySkill.noneHelpEmpty')}
        </p>
      </Field>
      {result && !result.ok ? (
        <SettingsBanner kind="error">
          {t(ERROR_KEYS[result.code] ?? 'settings.mySkill.error.failed')}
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
      description={t('settings.mySkill.destinations.body')}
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
