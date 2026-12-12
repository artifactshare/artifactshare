import { useId, type ReactNode } from 'react'
import { Stack } from '~/components/layout/stack'
import { settingsSubheadingClassName } from './settings-text-styles'

export function SettingsSubsection({
  title,
  headingId,
  children,
}: {
  title: string
  headingId?: string
  children: ReactNode
}) {
  const fallbackId = `settings-subsection-${useId()}`
  const id = headingId ?? fallbackId
  return (
    <Stack asChild gap="3">
      <section aria-labelledby={id}>
        <h3 id={id} className={settingsSubheadingClassName}>
          {title}
        </h3>
        {children}
      </section>
    </Stack>
  )
}
