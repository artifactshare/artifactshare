import { Button } from '@artifactshare/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import { CaretDownIcon } from '@phosphor-icons/react'
import type { ComponentProps, Ref } from 'react'

type Way = { label: string; run: () => unknown }

export function OtherWays({
  label,
  ways,
  ref,
  ...button
}: {
  label: string
  ways: Way[]
  ref?: Ref<HTMLButtonElement>
} & Pick<
  ComponentProps<typeof Button>,
  'variant' | 'size' | 'className' | 'disabled'
>) {
  const [first, second] = ways
  if (!first) return null
  if (!second)
    return (
      <Button ref={ref} variant="ghost" {...button} onClick={first.run}>
        {first.label}
      </Button>
    )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={ref} variant="ghost" {...button}>
          {label}
          <CaretDownIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-auto">
        {ways.map((way) => (
          <DropdownMenuItem key={way.label} onSelect={way.run}>
            {way.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
