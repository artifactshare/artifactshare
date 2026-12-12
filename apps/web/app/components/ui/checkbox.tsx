import * as React from 'react'
import { Checkbox as CheckboxPrimitive } from 'radix-ui'
import { CheckIcon } from '@phosphor-icons/react'
import { cn } from '~/lib/utils'

export function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'border-foreground data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground focus-visible:ring-ring disabled:data-[state=checked]:bg-muted disabled:data-[state=checked]:text-foreground aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 aria-invalid:focus-visible:ring-ring size-4 shrink-0 rounded border focus-visible:ring-2 disabled:cursor-not-allowed disabled:border-dashed aria-invalid:ring-3 aria-invalid:focus-visible:ring-2',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator>
        <CheckIcon className="size-3.5" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}
