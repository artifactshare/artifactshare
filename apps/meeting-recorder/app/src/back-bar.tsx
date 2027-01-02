import { Button } from '@artifactshare/ui/button'
import { ArrowLeftIcon } from '@phosphor-icons/react'

import { keepFocus } from './keep-focus'
import type { Left } from './view'
import { t } from './i18n/text.ts'

export function BackBar({
  left,
  onBack,
}: {
  left: Left | undefined
  onBack: (left: Left) => void
}) {
  const text = t().meeting
  return (
    <>
      <p role="status" className="sr-only">
        {left && text.transcriptShown}
      </p>
      {left && (
        <div
          data-ask="back"
          className="border-divider bg-surface-warm shrink-0 border-t"
        >
          <div className="mx-auto flex w-full max-w-(--spacing-guide-prose-max) items-center gap-3 px-6 py-2">
            <Button
              variant="outline"
              ref={keepFocus}
              onClick={() => onBack(left)}
            >
              <ArrowLeftIcon aria-hidden="true" />
              {text.backTo[left.tab]}
            </Button>
            <p aria-hidden="true" className="text-muted-foreground text-sm">
              {text.transcriptShown}
            </p>
          </div>
        </div>
      )}
    </>
  )
}
