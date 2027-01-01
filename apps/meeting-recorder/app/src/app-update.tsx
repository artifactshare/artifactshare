import { Button } from '@artifactshare/ui/button'

import { type Setup, checkUpdate } from './api'
import { focusOnce } from './hooks'
import { Done, ErrorNote, Heading } from './parts'
import { UpdateNotice } from './update-notice'
import { t } from './i18n/text.ts'

const passFocusOn = (button: HTMLButtonElement) => () => {
  if (document.activeElement === button) button.closest('section')?.focus()
}

export function AppUpdate({
  setup: { version, update },
  takesFocus,
  onChecked,
}: {
  setup: Setup
  takesFocus: boolean
  onChecked: () => Promise<void>
}) {
  const text = t().update
  const check = async () => {
    await checkUpdate().catch(console.error)
    await onChecked()
  }
  return (
    <section
      ref={takesFocus ? focusOnce : undefined}
      tabIndex={-1}
      aria-label={text.section}
      className="flex flex-col gap-3 text-sm outline-none"
    >
      <Heading>{text.section}</Heading>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-muted-foreground tabular-nums">
            {text.version(version)}
          </p>
          <div role="status" className="mt-1 text-pretty empty:mt-0">
            {update === 'checking' && <p>{text.checkingBody}</p>}
            {update === 'downloading' && <p>{text.downloadingBody}</p>}
            {update === 'latest' && <Done>{text.latest}</Done>}
            {update === 'waiting' && <p>{text.waiting}</p>}
            {update === 'ready' && <p className="sr-only">{text.title}</p>}
          </div>
        </div>
        {update !== 'ready' && update !== 'waiting' && (
          <Button
            ref={passFocusOn}
            variant="outline"
            size="sm"
            onClick={check}
            pending={update === 'checking' || update === 'downloading'}
            pendingLabel={
              update === 'downloading' ? text.downloading : text.checking
            }
          >
            {' '}
            {text.check}
          </Button>
        )}
      </div>
      {update === 'failed' && <ErrorNote>{text.checkFailed}</ErrorNote>}
      {update === 'ready' && <UpdateNotice />}
    </section>
  )
}
