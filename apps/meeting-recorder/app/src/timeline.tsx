import { cn } from '@artifactshare/ui/utils'
import { type CSSProperties, type PointerEvent, useRef, useState } from 'react'

import type { Segment } from './api'
import { clock } from './format'
import { type Aim, type Lane, aimAt } from './lanes'
import { t } from './i18n/text.ts'

const VOICES = [
  { fill: 'fill-(--voice-1)', dot: 'bg-(--voice-1)' },
  { fill: 'fill-(--voice-2)', dot: 'bg-(--voice-2)' },
  { fill: 'fill-(--voice-3)', dot: 'bg-(--voice-3)' },
  { fill: 'fill-(--voice-4)', dot: 'bg-(--voice-4)' },
  { fill: 'fill-(--voice-5)', dot: 'bg-(--voice-5)' },
  { fill: 'fill-(--voice-6)', dot: 'bg-(--voice-6)' },
] as const
const MORE = { fill: 'fill-(--voice-more)', dot: 'bg-(--voice-more)' }
const voiceAt = (i: number) => VOICES[i] ?? MORE

const LANE_PX = 8
const MAX_PX = 32
const THINNEST = 1 / 800

export function VoiceDot({ at }: { at: number }) {
  return (
    <span
      aria-hidden="true"
      className={cn('size-2 shrink-0 rounded-full', voiceAt(at).dot)}
    />
  )
}

export function Timeline({
  lanes,
  segments,
  nameOf,
  time,
  length,
  speaking,
  disabled,
  onSeek,
}: {
  lanes: Lane[]
  segments: Segment[]
  nameOf: (segment: Segment) => string
  time: number
  length: number
  speaking: string | undefined
  disabled: boolean
  onSeek: (seconds: number) => void
}) {
  const [aim, setAim] = useState<Aim & { isHeld: boolean }>()
  const slider = useRef<HTMLInputElement>(null)
  const share = (seconds: number) =>
    `${length > 0 ? Math.min(seconds / length, 1) * 100 : 0}%`
  const aimOf = (e: PointerEvent<HTMLElement>) => {
    const { left, width } = e.currentTarget.getBoundingClientRect()
    const at = Math.min(Math.max((e.clientX - left) / width, 0), 1) * length
    return aimAt(at, segments, length)
  }
  const shown = aim?.isHeld ? aim.at : time
  return (
    <div
      className={cn(
        'group/timeline relative flex h-10 touch-none items-center',
        disabled ? 'opacity-50' : 'cursor-pointer',
      )}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        slider.current?.focus({ preventScroll: true, focusVisible: false })
        setAim({ ...aimOf(e), isHeld: true })
      }}
      onPointerMove={(e) => {
        if (!disabled) setAim({ ...aimOf(e), isHeld: aim?.isHeld ?? false })
      }}
      onPointerUp={(e) => {
        if (!aim?.isHeld) return
        onSeek(aim.at)
        setAim(
          e.pointerType === 'mouse' ? { ...aim, isHeld: false } : undefined,
        )
      }}
      onPointerCancel={() => setAim(undefined)}
      onPointerLeave={() => !aim?.isHeld && setAim(undefined)}
    >
      <input
        ref={slider}
        type="range"
        data-seek
        aria-label={t().player.position}
        aria-valuetext={t().common.list([
          `${clock(time)} / ${clock(length)}`,
          ...(speaking ? [speaking] : []),
        ])}
        min={0}
        max={length}
        step={1}
        value={shown}
        disabled={disabled}
        onChange={(e) => onSeek(e.target.valueAsNumber)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setAim(undefined)
        }}
        className="peer pointer-events-none absolute inset-0 size-full opacity-0"
      />
      <div className="peer-focus-visible:outline-ring relative w-full rounded-sm outline-offset-4 peer-focus-visible:outline-2">
        <Lanes lanes={lanes} length={length} />
        {shown > 0 && (
          <div
            className="bg-background/55 absolute inset-y-0 right-0"
            style={{ left: share(shown) }}
          />
        )}
      </div>
      {aim && !aim.isHeld && (
        <div
          className="bg-foreground/40 pointer-events-none absolute inset-y-1 w-px"
          style={{ left: share(aim.at) }}
        />
      )}
      <div
        className="bg-foreground ring-background pointer-events-none absolute inset-y-1 -ml-0.5 w-1 rounded-full ring-2"
        style={{ left: share(shown) }}
      />
      {aim && (
        <Preview
          aim={aim}
          left={share(aim.at)}
          name={aim.segment && nameOf(aim.segment)}
          lanes={lanes}
        />
      )}
    </div>
  )
}

function Lanes({ lanes, length }: { lanes: Lane[]; length: number }) {
  const rows = Math.max(lanes.length, 1)
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${Math.max(length, 1)} ${rows}`}
      preserveAspectRatio="none"
      className="block w-full"
      style={{ height: Math.min(rows * LANE_PX, MAX_PX) }}
    >
      {Array.from({ length: rows }, (_, i) => (
        <rect
          key={i}
          y={i + 0.1}
          width="100%"
          height={0.8}
          className="fill-chip-muted"
        />
      ))}
      {lanes.map(({ name, spans }, i) => (
        <path
          key={name}
          className={voiceAt(i).fill}
          d={spans
            .map(({ start, end }) => {
              const width = Math.max(end - start, length * THINNEST)
              return `M${start} ${i + 0.1}h${width}v.8h${-width}z`
            })
            .join('')}
        />
      ))}
    </svg>
  )
}

function Preview({
  aim: { at, segment },
  left,
  name,
  lanes,
}: {
  aim: Aim
  left: string
  name: string | undefined
  lanes: Lane[]
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'bg-popover text-popover-foreground border-border pointer-events-none absolute bottom-full z-10 mb-1 rounded-[var(--r-md)] border px-3 py-2 text-xs shadow-(--shadow-md)',
        segment
          ? 'left-[clamp(0px,calc(var(--at)-9rem),calc(100%-18rem))] w-72'
          : 'left-[clamp(0px,calc(var(--at)-2rem),calc(100%-4rem))] w-16 text-center',
      )}
      style={{ '--at': left } as CSSProperties}
    >
      <p className="flex items-center gap-1.5">
        <span className="font-semibold tabular-nums">{clock(at)}</span>
        {name && (
          <>
            <VoiceDot at={lanes.findIndex((lane) => lane.name === name)} />
            <span className="truncate">{name}</span>
          </>
        )}
      </p>
      {segment && <p className="mt-1 line-clamp-2 text-sm">{segment.text}</p>}
    </div>
  )
}
