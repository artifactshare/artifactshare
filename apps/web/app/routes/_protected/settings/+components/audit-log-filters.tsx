import { type ChangeEvent, useRef, useState } from 'react'
import { Form, Link } from 'react-router'
import { FunnelSimpleIcon } from '@phosphor-icons/react'
import { Button } from '@artifactshare/ui/button'
import { Field, FieldLabel } from '@artifactshare/ui/field'
import { cn } from '@artifactshare/ui/utils'
import { Input } from '@artifactshare/ui/input'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { TeamMutedParagraph } from '~/components/form/team-muted'
import {
  AUDIT_LOG_ACTIONS,
  type AuditLogFilters,
  auditLogSearch,
} from '~/lib/audit-log'
import { auditFiltersText } from '../+lib/audit-event-text'
import { FilterSelect } from './filter-select'

const PEOPLE_LIST_ID = 'audit-people'
const HINT_ID = 'audit-hint'
const FIELDS_ID = 'audit-fields'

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
  const [open, setOpen] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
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
  const clear = (
    <Button asChild variant="ghost">
      <Link to="/settings/activity">{t('team.audit.clear')}</Link>
    </Button>
  )
  return (
    <Form
      method="get"
      role="search"
      aria-label={t('team.audit.filters')}
      onSubmit={() => {
        if (!open) return
        toggleRef.current?.focus()
        setOpen(false)
      }}
    >
      <div className="content-narrow:flex hidden flex-wrap items-center gap-3">
        <Button
          ref={toggleRef}
          type="button"
          variant="outline"
          aria-expanded={open}
          aria-controls={FIELDS_ID}
          onClick={() => setOpen(!open)}
        >
          <FunnelSimpleIcon />
          {t('team.audit.filters.toggle')}
        </Button>
        {filtered && !open ? (
          <>
            {clear}
            <TeamMutedParagraph className="m-0 w-full [overflow-wrap:anywhere]">
              {auditFiltersText(filters, t)}
            </TeamMutedParagraph>
          </>
        ) : null}
      </div>
      <div
        id={FIELDS_ID}
        className={cn(
          'flex flex-wrap items-end gap-3',
          open ? 'content-narrow:mt-3' : 'content-narrow:hidden',
        )}
      >
        <div className="content-narrow:grid-cols-2 content-narrow:w-full grid grid-cols-[repeat(2,--spacing(40))] gap-3">
          <Field className="min-w-0">
            <FieldLabel htmlFor="audit-from">{t('team.audit.from')}</FieldLabel>
            <Input {...field('from')} type="date" max={draft.to} />
          </Field>
          <Field className="min-w-0">
            <FieldLabel htmlFor="audit-to">{t('team.audit.to')}</FieldLabel>
            <Input {...field('to')} type="date" min={draft.from} />
          </Field>
        </div>
        <Field className="content-narrow:w-full w-60">
          <FieldLabel htmlFor="audit-person">
            {t('team.audit.person')}
          </FieldLabel>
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
        {filtered ? clear : null}
        <TeamMutedParagraph id={HINT_ID} className="m-0 w-full">
          {t('team.audit.hint')}
        </TeamMutedParagraph>
      </div>
    </Form>
  )
}
