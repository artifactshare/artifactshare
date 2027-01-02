import { type ChangeEvent, useState } from 'react'
import { Form, Link } from 'react-router'
import { Button } from '@artifactshare/ui/button'
import { Field, FieldLabel } from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { TeamMutedParagraph } from '~/components/form/team-muted'
import {
  AUDIT_LOG_ACTIONS,
  type AuditLogFilters,
  auditLogSearch,
} from '~/lib/audit-log'
import { FilterSelect } from './filter-select'

const PEOPLE_LIST_ID = 'audit-people'
const HINT_ID = 'audit-hint'

export function AuditLogFilterForm({
  filters,
  people,
  filtered,
}: {
  filters: AuditLogFilters
  people: string[]
  filtered: boolean
}) {
  const { t } = useT()
  const [applied, setApplied] = useState(filters)
  const [draft, setDraft] = useState(filters)
  if (auditLogSearch(applied) !== auditLogSearch(filters)) {
    setApplied(filters)
    setDraft(filters)
  }
  const field = (name: 'from' | 'to' | 'person' | 'file') => ({
    id: `audit-${name}`,
    name,
    value: draft[name],
    onChange: (event: ChangeEvent<HTMLInputElement>) =>
      setDraft({ ...draft, [name]: event.currentTarget.value }),
  })
  const actions = Object.keys(AUDIT_LOG_ACTIONS).map((action) => [
    action,
    t(`team.audit.action.${action}` as TKey),
  ])
  return (
    <Form
      method="get"
      role="search"
      aria-label={t('team.audit.filters')}
      className="flex flex-wrap items-end gap-3"
    >
      <Field className="content-narrow:w-auto content-narrow:flex-1 content-narrow:basis-36 w-40">
        <FieldLabel htmlFor="audit-from">{t('team.audit.from')}</FieldLabel>
        <Input {...field('from')} type="date" max={draft.to} />
      </Field>
      <Field className="content-narrow:w-auto content-narrow:flex-1 content-narrow:basis-36 w-40">
        <FieldLabel htmlFor="audit-to">{t('team.audit.to')}</FieldLabel>
        <Input {...field('to')} type="date" min={draft.from} />
      </Field>
      <Field className="content-narrow:w-full w-60">
        <FieldLabel htmlFor="audit-person">{t('team.audit.person')}</FieldLabel>
        <Input
          {...field('person')}
          inputMode="email"
          autoComplete="off"
          list={PEOPLE_LIST_ID}
          aria-describedby={HINT_ID}
        />
        <datalist id={PEOPLE_LIST_ID}>
          {people.map((email) => (
            <option key={email} value={email} />
          ))}
        </datalist>
      </Field>
      <Field className="content-narrow:w-full w-60">
        <FieldLabel htmlFor="audit-file">{t('team.audit.file')}</FieldLabel>
        <Input {...field('file')} autoComplete="off" />
      </Field>
      <FilterSelect
        key={filters.action}
        id="audit-action"
        name="action"
        label={t('team.audit.action')}
        initialValue={filters.action || 'all'}
        className="content-narrow:w-auto content-narrow:flex-1 w-52"
        options={{
          all: t('team.audit.action.all'),
          ...Object.fromEntries(actions),
        }}
      />
      <Button type="submit" variant="outline">
        {t('team.audit.apply')}
      </Button>
      {filtered ? (
        <Button asChild variant="ghost">
          <Link to="/settings/activity">{t('team.audit.clear')}</Link>
        </Button>
      ) : null}
      <TeamMutedParagraph id={HINT_ID} className="m-0 w-full">
        {t('team.audit.hint')}
      </TeamMutedParagraph>
    </Form>
  )
}
