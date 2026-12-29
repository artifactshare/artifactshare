import { useId } from 'react'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { Label } from '@artifactshare/ui/label'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'
import { cn } from '@artifactshare/ui/utils'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'

export function CheckboxCard({
  id,
  label,
  description,
  checked,
  locked = false,
  onCheckedChange,
}: {
  id: string
  label: string
  description: string
  checked: boolean
  locked?: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const textId = useId()
  return (
    <Label
      htmlFor={id}
      className={cn(
        'border-divider cursor-pointer rounded-[var(--r-md)] border p-[var(--spacing-2)] font-normal',
        locked && 'cursor-not-allowed',
      )}
    >
      <Inline gap="2" align="start">
        <Checkbox
          id={id}
          aria-labelledby={`${textId}-label`}
          aria-describedby={`${textId}-description`}
          checked={checked}
          aria-disabled={locked || undefined}
          onCheckedChange={(value) => {
            if (!locked) onCheckedChange(value === true)
          }}
          className={cn(lockedClassName, 'mt-0.5')}
        />
        <Stack gap="0.5">
          <span id={`${textId}-label`} className="text-foreground text-sm">
            {label}
          </span>
          <small
            id={`${textId}-description`}
            className="text-muted-foreground text-xs"
          >
            {description}
          </small>
        </Stack>
      </Inline>
    </Label>
  )
}
