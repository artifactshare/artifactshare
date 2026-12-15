import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import { SpinnerIcon } from '@phosphor-icons/react'

import { cn } from '~/lib/utils'

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&:not([data-icon-size=auto])_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground [a]:hover:bg-primary/80',
        outline:
          'border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-border dark:bg-border/30 dark:hover:bg-border/50',
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-secondary/80 aria-expanded:bg-secondary aria-expanded:text-secondary-foreground',
        ghost:
          'hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50',
        destructive:
          'bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default:
          'h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&:not([data-icon-size=auto])_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&:not([data-icon-size=auto])_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        icon: 'size-8',
        'icon-xs':
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&:not([data-icon-size=auto])_svg:not([class*='size-'])]:size-3",
        'icon-sm':
          'size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg',
        'icon-lg': 'size-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  iconSize,
  pending,
  pendingLabel,
  onClick,
  children,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    // 'auto' keeps each icon's own width and height instead of the ones the
    // variant imposes. Set it on the button rather than overriding every icon.
    // Name no utility class here: Tailwind scans this file and would emit it.
    iconSize?: 'auto'
    pending?: boolean
    pendingLabel?: string
  }) {
  const Comp = asChild ? Slot.Root : 'button'
  const showsPending = pendingLabel !== undefined && !asChild

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-icon-size={iconSize}
      {...props}
      aria-disabled={pending || props['aria-disabled']}
      aria-busy={pending || props['aria-busy']}
      className={cn(
        buttonVariants({ variant, size }),
        pending && 'cursor-progress',
        className,
      )}
      onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
        if (pending) event.preventDefault()
        else onClick?.(event)
      }}
    >
      {showsPending ? (
        <span className="grid gap-[inherit]">
          <span
            className={cn(
              'col-start-1 row-start-1 inline-flex items-center justify-center gap-[inherit]',
              pending && 'invisible',
            )}
          >
            {children}
          </span>
          <span
            className={cn(
              'col-start-1 row-start-1 inline-flex items-center justify-center gap-[inherit]',
              !pending && 'invisible',
            )}
          >
            <SpinnerIcon
              aria-hidden="true"
              className={cn(
                'transition-opacity duration-0',
                pending
                  ? 'opacity-100 delay-300 motion-safe:animate-spin'
                  : 'opacity-0',
              )}
            />
            {pendingLabel}
          </span>
        </span>
      ) : (
        children
      )}
    </Comp>
  )
}

export { Button }
