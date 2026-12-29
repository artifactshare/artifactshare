import { TextAlignLeftIcon, XIcon } from '@phosphor-icons/react'
import { useRef, type RefObject } from 'react'
import { AppSidePanel } from '~/components/app/app-side-panel'
import { IconButton } from '@artifactshare/ui/icon-button'
import { SheetClose, SheetHeader, SheetTitle } from '@artifactshare/ui/sheet'
import { useT } from '~/hooks/use-t'
import { recordingClock, type MeetingRecord } from '~/lib/meeting'

type TranscriptPanelProps = {
  meeting: MeetingRecord | null | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  returnFocusRef: RefObject<HTMLElement | null>
  topbarCollapsed: boolean
}

export function TranscriptPanel({
  meeting,
  open,
  onOpenChange,
  returnFocusRef,
  topbarCollapsed,
}: TranscriptPanelProps) {
  const { t } = useT()
  const closedHereRef = useRef(false)
  if (!meeting) return null
  return (
    <AppSidePanel
      open={open}
      onOpenChange={(next) => {
        closedHereRef.current = !next
        onOpenChange(next)
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (closedHereRef.current) returnFocusRef.current?.focus()
        closedHereRef.current = false
      }}
      topbar={topbarCollapsed ? 'none' : 'viewer'}
      aria-describedby={undefined}
    >
      <SheetHeader>
        <SheetTitle>
          <TextAlignLeftIcon size={16} aria-hidden="true" />
          <span>{t('meeting.transcript')}</span>
        </SheetTitle>
        <SheetClose asChild>
          <IconButton
            type="button"
            icon={XIcon}
            size="md"
            aria-label={t('common.close')}
          />
        </SheetClose>
      </SheetHeader>
      <TranscriptPanelBody meeting={meeting} />
    </AppSidePanel>
  )
}

function TranscriptPanelBody({ meeting }: { meeting: MeetingRecord }) {
  const { t } = useT()
  const notes = meeting.notes.trim()
  return (
    <div
      role="region"
      aria-label={t('meeting.transcript')}
      tabIndex={0}
      className="focus-visible:outline-ring flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3.5 text-sm leading-(--lh-loose)"
    >
      <p className="text-muted-foreground text-xs leading-(--lh-loose)">
        {t('meeting.onlyYou')}
      </p>
      {notes ? (
        <section className="border-divider flex flex-col gap-1 border-b pb-4">
          <h3 className="text-sm font-semibold">{t('meeting.notes')}</h3>
          <p className="whitespace-pre-wrap">{notes}</p>
        </section>
      ) : null}
      {meeting.transcript.length > 0 ? (
        <ol className="flex flex-col">
          {meeting.transcript.map((utterance, index) => {
            const continues =
              meeting.transcript[index - 1]?.speaker === utterance.speaker
            return (
              <li
                key={`${utterance.start}:${utterance.speaker}:${utterance.text}`}
                className={
                  continues
                    ? 'flex items-baseline gap-2 pt-1'
                    : 'flex items-baseline gap-2 pt-4 first:pt-0'
                }
              >
                <span className="text-muted-foreground w-12 shrink-0 text-xs leading-(--lh-loose) tabular-nums">
                  {recordingClock(utterance.start)}
                </span>
                <div className="min-w-0 flex-1 wrap-anywhere">
                  <div className={continues ? 'sr-only' : 'font-semibold'}>
                    {utterance.speaker}
                  </div>
                  <p>{utterance.text}</p>
                </div>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="text-muted-foreground">{t('meeting.noSpeech')}</p>
      )}
    </div>
  )
}
