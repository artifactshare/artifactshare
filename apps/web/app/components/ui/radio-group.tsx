import * as React from 'react'
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui'

import { cn } from '~/lib/utils'

const ARROW_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

function RadioGroup({
  className,
  onKeyDown,
  onFocus,
  onBlur,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Root>) {
  const arrowed = React.useRef(false)
  return (
    <RadioGroupPrimitive.Root
      data-slot="radio-group"
      className={cn('grid w-full gap-2', className)}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        arrowed.current = ARROW_KEYS.has(event.key)
      }}
      onFocus={(event) => {
        onFocus?.(event)
        // quirk(radix): an arrow key moves focus on a timer and checks the radio only if the key is still down then, so a quick tap moved focus without selecting.
        if (!arrowed.current) return
        arrowed.current = false
        const radio = event.target
        if (
          radio instanceof HTMLButtonElement &&
          radio.getAttribute('aria-checked') === 'false'
        )
          radio.click()
      }}
      onBlur={(event) => {
        onBlur?.(event)
        if (!event.currentTarget.contains(event.relatedTarget))
          arrowed.current = false
      }}
      {...props}
    />
  )
}

function RadioGroupItem({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-group-item"
      className={cn(
        'group/radio-group-item peer border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-border/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground dark:data-checked:bg-primary relative flex aspect-square size-4 shrink-0 rounded-full border outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50 disabled:[--input:var(--border)] aria-invalid:ring-3',
        className,
      )}
      {...props}
    >
      <RadioGroupPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex size-4 items-center justify-center"
      >
        <span className="bg-primary-foreground absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full" />
      </RadioGroupPrimitive.Indicator>
    </RadioGroupPrimitive.Item>
  )
}

export { RadioGroup, RadioGroupItem }
