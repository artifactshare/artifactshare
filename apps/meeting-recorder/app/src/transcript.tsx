import { Input } from '@artifactshare/ui/input'
import { cn } from '@artifactshare/ui/utils'

import type { Segment } from './api'
import { useFollow } from './hooks'
import { PlayFrom } from './player'
import { t } from './i18n/text.ts'

const languageOf = (text: string) =>
  /[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}]/u.test(text) ? 'ja' : 'en'

export function Transcript({
  segments,
  nameOf,
  playing,
  jumps,
  onPlay,
}: {
  segments: Segment[]
  nameOf: (segment: Segment) => string
  playing: Segment | undefined
  jumps: number
  onPlay: ((seconds: number) => void) | undefined
}) {
  const list = useFollow(playing ? segments.indexOf(playing) : -1, jumps)
  return (
    <ol ref={list} className="-mx-3 flex flex-col">
      {segments.map((segment, i) => {
        const name = nameOf(segment)
        const before = segments[i - 1]
        const goesOn = before !== undefined && nameOf(before) === name
        return (
          <li
            key={`${segment.source}${segment.start}`}
            aria-current={segment === playing ? 'true' : undefined}
            className={cn(
              'aria-[current]:bg-link-soft flex items-start gap-2 rounded-[var(--r-md)] px-1 py-1',
              !goesOn && 'mt-3 first:mt-0',
            )}
          >
            <PlayFrom seconds={segment.start} onPlay={onPlay} />
            <div className="min-w-0 flex-1">
              <p
                className={
                  goesOn ? 'sr-only' : 'text-sm leading-6 font-semibold'
                }
              >
                {name}
              </p>
              <p
                lang={segment.unread ? undefined : languageOf(segment.text)}
                className={cn(
                  'text-base leading-(--lh-prose) wrap-anywhere',
                  segment.unread && 'text-muted-foreground',
                )}
              >
                {segment.text}
              </p>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

export function VoiceNames({
  voices,
  isHeard,
  names,
  onChange,
}: {
  voices: string[]
  isHeard: (voice: number) => boolean
  names: string[]
  onChange: (names: string[]) => void
}) {
  if (voices.length === 0) return null
  return (
    <div
      className="mb-6 flex flex-wrap items-center gap-2"
      role="group"
      aria-labelledby="voice-names"
    >
      <span id="voice-names" className="text-muted-foreground text-sm">
        {t().meeting.voices}
      </span>
      {voices.map(
        (voice, i) =>
          isHeard(i) && (
            <Input
              key={voice}
              className="w-32"
              aria-label={t().meeting.voiceName(voice)}
              value={names[i] ?? ''}
              placeholder={voice}
              onChange={(e) =>
                onChange(
                  voices.map((_, j) =>
                    j === i ? e.target.value : (names[j] ?? ''),
                  ),
                )
              }
            />
          ),
      )}
    </div>
  )
}
