import type { ReactNode } from 'react'
import { Stack } from '~/components/layout/stack'
import { cn } from '@artifactshare/ui/utils'
import { TeamMutedParagraph } from './team-muted'

export function SettingsSection({
  id,
  headingId,
  title,
  description,
  readOnlyGuidance,
  guidanceId,
  actions,
  children,
}: {
  id?: string
  headingId?: string
  title?: ReactNode
  description?: ReactNode
  readOnlyGuidance?: string
  guidanceId?: string
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <Stack asChild gap="4">
      <section id={id}>
        <div className="max-stack:flex-col border-divider flex items-start justify-between gap-4 border-b pb-3">
          <div>
            {title ? (
              <h2
                id={headingId}
                tabIndex={headingId ? -1 : undefined}
                className="m-0 text-base font-semibold"
              >
                {title}
              </h2>
            ) : null}
            {description ? (
              <TeamMutedParagraph className={cn('m-0', title && 'mt-1')}>
                {description}
              </TeamMutedParagraph>
            ) : null}
            {readOnlyGuidance && (
              <TeamMutedParagraph id={guidanceId} className="m-0 mt-1">
                {readOnlyGuidance}
              </TeamMutedParagraph>
            )}
          </div>
          {actions}
        </div>
        {children ? (
          <div className="gap-field flex flex-col">{children}</div>
        ) : null}
      </section>
    </Stack>
  )
}
