import { cn } from '@artifactshare/ui/utils'
import {
  MicrophoneIcon,
  MicrophoneSlashIcon,
  RecordIcon,
  SpeakerHighIcon,
} from '@phosphor-icons/react'

import { clock } from './format'
import { t } from './i18n/text.ts'

export function RecordingTime({ seconds }: { seconds: number }) {
  return (
    <p className="flex items-center gap-2 whitespace-nowrap">
      <span className="text-destructive flex items-center gap-1.5 text-sm font-semibold">
        <RecordIcon weight="fill" aria-hidden="true" />
        {t().record.now}
      </span>
      <span className="text-lg font-semibold tabular-nums">
        {clock(seconds)}
      </span>
    </p>
  )
}

const BARS = 12

export function LevelMeter({
  of,
  level,
}: {
  of: 'me' | 'others'
  level: number
}) {
  const { name, on, off } = t().record.sound[of]
  const share = level > 0 ? (20 * Math.log10(level) + 60) / 48 : 0
  const lit = Math.round(Math.min(Math.max(share, 0), 1) * BARS)
  const Icon =
    of === 'others'
      ? SpeakerHighIcon
      : level > 0
        ? MicrophoneIcon
        : MicrophoneSlashIcon
  return (
    <div className="text-muted-foreground flex items-center gap-2 text-xs whitespace-nowrap">
      <Icon size={14} aria-hidden="true" />
      <span>{name}</span>
      <span className="flex gap-0.5" role="img" aria-label={lit > 0 ? on : off}>
        {Array.from({ length: BARS }, (_, i) => (
          <span
            key={i}
            className={cn(
              'h-3.5 w-0.75 rounded-full',
              i < lit ? 'bg-success' : 'bg-border-strong',
            )}
          />
        ))}
      </span>
    </div>
  )
}
