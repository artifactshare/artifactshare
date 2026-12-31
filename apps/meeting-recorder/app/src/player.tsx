import { Button } from '@artifactshare/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@artifactshare/ui/tooltip'
import { cn } from '@artifactshare/ui/utils'
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  LockSimpleIcon,
  PauseIcon,
  PlayIcon,
} from '@phosphor-icons/react'
import {
  type ComponentProps,
  type MouseEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react'

import type { Detail, Segment } from './api'
import { clock } from './format'
import { useKeys } from './hooks'
import { focusPage } from './keep-focus'
import { type Lane, lanesOf, lineAt, speakingAt } from './lanes'
import { ErrorNote, Facts } from './parts'
import { Timeline, VoiceDot } from './timeline'
import { t } from './i18n/text.ts'

const INAUDIBLE_DRIFT_S = 0.1
const SKIP_S = 10
const SPEEDS = [1, 1.25, 1.5, 1.75, 2]
const SPEED = 'playback-speed'
const MANY = 5

const usualSpeed = () => {
  const speed = Number(localStorage.getItem(SPEED))
  return SPEEDS.includes(speed) ? speed : 1
}

function setSpeedOf(track: HTMLAudioElement, speed: number) {
  track.defaultPlaybackRate = speed
  track.playbackRate = speed
}

export function usePlayer(files: Detail['audio'] | undefined) {
  const tracks = useRef<[HTMLAudioElement, HTMLAudioElement]>(undefined)
  const [playing, setPlaying] = useState(false)
  const [started, setStarted] = useState(false)
  const [failed, setFailed] = useState(false)
  const [time, setTime] = useState(0)
  const [jumps, setJumps] = useState(0)
  const [speed, setSpeed] = useState(usualSpeed)

  const pause = () => {
    for (const track of tracks.current ?? []) track.pause()
    setPlaying(false)
  }
  const fail = useEffectEvent(() => {
    pause()
    setFailed(true)
  })

  // agent-allow(effect): owns two audio elements outside React and stops them when the screen closes
  useEffect(() => {
    if (!files) return
    const pair: [HTMLAudioElement, HTMLAudioElement] = [
      new Audio(files[0]),
      new Audio(files[1]),
    ]
    const [lead, other] = pair
    tracks.current = pair
    for (const track of pair) setSpeedOf(track, usualSpeed())
    lead.ontimeupdate = () => {
      setTime(lead.currentTime)
      if (Math.abs(lead.currentTime - other.currentTime) > INAUDIBLE_DRIFT_S)
        other.currentTime = lead.currentTime
    }
    lead.onended = () => setPlaying(false)
    lead.onerror = other.onerror = () => fail()
    return () => {
      for (const track of pair) {
        track.onerror = null
        track.pause()
        track.removeAttribute('src')
        track.load()
      }
      tracks.current = undefined
      setPlaying(false)
      setStarted(false)
      setFailed(false)
      setTime(0)
    }
  }, [files])

  const seek = (seconds: number) => {
    for (const track of tracks.current ?? []) track.currentTime = seconds
    setTime(seconds)
    setStarted(true)
    setJumps((count) => count + 1)
  }
  const play = async () => {
    setStarted(true)
    setPlaying(true)
    setJumps((count) => count + 1)
    try {
      await Promise.all((tracks.current ?? []).map((track) => track.play()))
    } catch (e) {
      pause()
      if (!(e instanceof DOMException && e.name === 'AbortError'))
        setFailed(true)
    }
  }
  const playFrom = (seconds: number) => {
    if (failed) {
      setFailed(false)
      for (const track of tracks.current ?? []) track.load()
    }
    seek(seconds)
    void play()
  }
  const changeSpeed = (next: number) => {
    localStorage.setItem(SPEED, String(next))
    for (const track of tracks.current ?? []) setSpeedOf(track, next)
    setSpeed(next)
  }
  return {
    playing,
    started,
    failed,
    time,
    jumps,
    speed,
    seek,
    play,
    pause,
    playFrom,
    changeSpeed,
    ready: files !== undefined,
  }
}

const OWN_KEYS =
  'input:not([data-seek]), textarea, select, [contenteditable], [role=dialog], [role=alertdialog], [role=menu], [role=listbox]'
const OWN_SPACE = 'button, a, summary'

export function PlayerBar({
  player,
  length,
  segments,
  nameOf,
}: {
  player: ReturnType<typeof usePlayer>
  length: number
  segments: Segment[]
  nameOf: (segment: Segment) => string
}) {
  const text = t().player
  const lanes = lanesOf(segments, nameOf)
  const current = player.started ? lineAt(player.time, segments) : undefined
  const speaking = lanes.find(
    (lane) =>
      current && lane.name === nameOf(current) && speakingAt(player.time, lane),
  )?.name
  const skip = (by: number) =>
    player.seek(Math.min(Math.max(player.time + by, 0), length))
  const toggle = () => (player.playing ? player.pause() : void player.play())

  useKeys((e) => {
    const on = e.target instanceof Element ? e.target : document.body
    const isOnSlider = on.matches('[data-seek]')
    if (!player.ready || player.failed || on.closest(OWN_KEYS)) return
    if (!player.started && !isOnSlider) return
    const back = e.key === 'ArrowLeft' || (isOnSlider && e.key === 'ArrowDown')
    const ahead = e.key === 'ArrowRight' || (isOnSlider && e.key === 'ArrowUp')
    if (e.key === ' ') {
      if (on.closest(OWN_SPACE)) return
      if (!e.repeat) toggle()
    } else if (back) skip(-SKIP_S)
    else if (ahead) skip(SKIP_S)
    else return
    e.preventDefault()
  })

  if (player.failed)
    return (
      <footer
        aria-label={text.label}
        className="border-divider bg-background flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-t px-4 py-2"
      >
        <ErrorNote className="flex-1">{text.failed}</ErrorNote>
        <Button variant="outline" onClick={() => player.playFrom(player.time)}>
          {text.retry}
        </Button>
      </footer>
    )
  return (
    <footer
      aria-label={text.label}
      className="border-divider bg-background shrink-0 border-t px-4 pt-1 pb-2"
    >
      <Timeline
        lanes={lanes}
        segments={segments}
        nameOf={nameOf}
        time={player.time}
        length={length}
        speaking={speaking}
        disabled={!player.ready}
        onSeek={player.seek}
      />
      <div className="flex items-center gap-3">
        <div className="-ml-2 flex shrink-0 items-center">
          <Control
            label={text.back(SKIP_S)}
            hint={player.started ? '←' : undefined}
            size="lg"
            className="gap-0.5 px-2 text-xs tabular-nums"
            disabled={!player.ready}
            onClick={() => skip(-SKIP_S)}
          >
            <ArrowCounterClockwiseIcon aria-hidden="true" />
            {SKIP_S}
          </Control>
          <Control
            label={player.playing ? text.pause : text.play}
            hint={player.started ? text.space : undefined}
            variant="outline"
            className="mx-1 rounded-full"
            disabled={!player.ready}
            onClick={toggle}
          >
            {player.playing ? (
              <PauseIcon weight="fill" aria-hidden="true" />
            ) : (
              <PlayIcon weight="fill" aria-hidden="true" />
            )}
          </Control>
          <Control
            label={text.forward(SKIP_S)}
            hint={player.started ? '→' : undefined}
            size="lg"
            className="gap-0.5 px-2 text-xs tabular-nums"
            disabled={!player.ready}
            onClick={() => skip(SKIP_S)}
          >
            <ArrowClockwiseIcon aria-hidden="true" />
            {SKIP_S}
          </Control>
        </div>
        <span className="flex shrink-0 gap-1.5 text-xs whitespace-nowrap tabular-nums">
          <span>{clock(player.time)}</span>
          <span className="text-muted-foreground">/ {clock(length)}</span>
        </span>
        <Speakers lanes={lanes} speaking={speaking} />
        <Speed
          speed={player.speed}
          disabled={!player.ready}
          onChange={player.changeSpeed}
        />
        <Facts
          title={text.onlyHere}
          className="border-divider flex shrink-0 items-center gap-1 border-l pl-3 whitespace-nowrap"
        >
          <LockSimpleIcon size={14} aria-hidden="true" />
          <span className="max-stack:sr-only">{text.onlyHere}</span>
        </Facts>
      </div>
    </footer>
  )
}

function leaveSpaceToPlayer(e: MouseEvent) {
  e.preventDefault()
  if (document.activeElement?.matches(OWN_SPACE)) focusPage()
}

function Control({
  label,
  hint,
  ...props
}: { label: string; hint?: string } & ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label={label}
          onMouseDown={leaveSpaceToPlayer}
          {...props}
        />
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {hint && <span className="opacity-70">{hint}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

function Speakers({
  lanes,
  speaking,
}: {
  lanes: Lane[]
  speaking: string | undefined
}) {
  return (
    <ul
      aria-label={t().player.speakers}
      className="flex min-w-0 flex-1 gap-x-4 overflow-hidden text-xs leading-5"
    >
      {lanes.map(({ name }, i) => (
        <li
          key={name}
          title={name}
          className={cn(
            'flex max-w-32 min-w-0 items-center gap-1.5',
            name === speaking
              ? 'text-foreground shrink-0 font-semibold'
              : 'text-muted-foreground',
          )}
        >
          <VoiceDot at={i} />
          <span
            className={cn(
              'truncate',
              lanes.length >= MANY && name !== speaking && 'max-topbar:sr-only',
            )}
          >
            {name}
          </span>
        </li>
      ))}
    </ul>
  )
}

function Speed({
  speed,
  disabled,
  onChange,
}: {
  speed: number
  disabled: boolean
  onChange: (speed: number) => void
}) {
  const { speedIs, times } = t().player
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 tabular-nums"
          aria-label={speedIs(speed)}
          disabled={disabled}
        >
          {times(speed)}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end">
        <DropdownMenuRadioGroup
          value={String(speed)}
          onValueChange={(value) => onChange(Number(value))}
        >
          {SPEEDS.map((choice) => (
            <DropdownMenuRadioItem
              key={choice}
              value={String(choice)}
              className="tabular-nums"
            >
              {times(choice)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function PlayFrom({
  seconds,
  onPlay,
}: {
  seconds: number
  onPlay: ((seconds: number) => void) | undefined
}) {
  if (!onPlay)
    return (
      <Facts className="min-w-16 px-2 py-1 text-center">{clock(seconds)}</Facts>
    )
  return (
    <Button
      variant="ghost"
      size="xs"
      className="text-faint hover:text-foreground min-w-16 font-normal tabular-nums"
      aria-label={t().player.playFrom(clock(seconds))}
      onMouseDown={leaveSpaceToPlayer}
      onClick={() => onPlay(seconds)}
    >
      <PlayIcon weight="fill" aria-hidden="true" />
      {clock(seconds)}
    </Button>
  )
}
