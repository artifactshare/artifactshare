import { BaseControl, useControl } from '@conform-to/react/future'
import { useRef, useState } from 'react'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { useT } from '~/hooks/use-t'
import { NO_SKILL } from '~/lib/default-skill-form'

export function SkillSelect({
  id,
  name,
  defaultValue,
  choices,
  officials = [],
  noneLabel,
  pending,
  invalid,
  describedBy,
}: {
  id: string
  name: string
  defaultValue: string
  choices: Array<{ id: string; title: string }>
  officials?: Array<{ id: string; title: string }>
  noneLabel: string
  pending: boolean
  invalid: boolean
  describedBy: string
}) {
  const { t } = useT()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const control = useControl({
    defaultValue,
    onFocus: () => triggerRef.current?.focus(),
  })
  const title =
    control.value === NO_SKILL
      ? noneLabel
      : ([...officials, ...choices].find(
          (choice) => choice.id === control.value,
        )?.title ?? noneLabel)
  return (
    <>
      <BaseControl
        name={name}
        defaultValue={defaultValue}
        ref={control.register}
      />
      <Select
        open={open}
        onOpenChange={(next) => setOpen(next && !pending)}
        value={control.value}
        onValueChange={pending ? undefined : control.change}
      >
        <SelectTrigger
          ref={triggerRef}
          id={id}
          className="w-full max-w-sm aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:[--input:var(--border)]"
          aria-invalid={invalid || undefined}
          aria-disabled={pending || undefined}
          aria-describedby={describedBy}
        >
          <SelectValue placeholder={t('settings.skills.choose')}>
            {title}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_SKILL}>{noneLabel}</SelectItem>
          {choices.map((choice) => (
            <SelectItem key={choice.id} value={choice.id}>
              {choice.title}
            </SelectItem>
          ))}
          {officials.length > 0 ? <SelectSeparator /> : null}
          {officials.length > 0 ? (
            <SelectGroup>
              <SelectLabel>{t('settings.skills.officials')}</SelectLabel>
              {officials.map((official) => (
                <SelectItem key={official.id} value={official.id}>
                  {official.title}
                </SelectItem>
              ))}
            </SelectGroup>
          ) : null}
        </SelectContent>
      </Select>
    </>
  )
}
