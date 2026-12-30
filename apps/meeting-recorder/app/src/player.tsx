import { Button } from '@artifactshare/ui/button'
import { LockSimpleIcon, PauseIcon, PlayIcon } from '@phosphor-icons/react'
import { type CSSProperties, useEffect, useRef, useState } from 'react'

import type { Detail } from './api'
import { clock } from './format'
import { ErrorNote, Facts } from './parts'
import { t } from './i18n/text.ts'

const INAUDIBLE_DRIFT_S = 0.1

export function usePlayer(files: Detail['audio'] | undefined) {
  const tracks = useRef<[HTMLAudioElement, HTMLAudioElement]>(undefined)
  const [playing, setPlaying] = useState(false)
  const [started, setStarted] = useState(false)
  const [failed, setFailed] = useState(false)
  const [time, setTime] = useState(0)

  // agent-allow(effect): owns two audio elements outside React and stops them when the screen closes
  useEffect(() => {
    if (!files) return
    const pair: [HTMLAudioElement, HTMLAudioElement] = [
      new Audio(files[0]),
      new Audio(files[1]),
    ]
    const [lead, other] = pair
    tracks.current = pair
    lead.ontimeupdate = () => {
      setTime(lead.currentTime)
      if (Math.abs(lead.currentTime - other.currentTime) > INAUDIBLE_DRIFT_S)
        other.currentTime = lead.currentTime
    }
    lead.onended = () => setPlaying(false)
    lead.onerror = other.onerror = () => setFailed(true)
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
  }
  const play = async () => {
    setStarted(true)
    setPlaying(true)
    try {
      await Promise.all((tracks.current ?? []).map((track) => track.play()))
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError'))
        setFailed(true)
      setPlaying(false)
    }
  }
  const pause = () => {
    for (const track of tracks.current ?? []) track.pause()
    setPlaying(false)
  }
  const playFrom = (seconds: number) => {
    seek(seconds)
    void play()
  }
  return {
    playing,
    started,
    failed,
    time,
    seek,
    play,
    pause,
    playFrom,
    ready: files !== undefined,
  }
}

export function PlayerBar({
  player,
  length,
}: {
  player: ReturnType<typeof usePlayer>
  length: number
}) {
  return (
    <footer
      aria-label={t().player.label}
      className="border-divider bg-background flex min-h-14 shrink-0 items-center gap-3 border-t px-3 py-2"
    >
      {player.failed ? (
        <ErrorNote className="flex-1">{t().player.failed}</ErrorNote>
      ) : (
        <>
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={player.playing ? t().player.pause : t().player.play}
            onClick={player.playing ? player.pause : player.play}
            disabled={!player.ready}
          >
            {player.playing ? (
              <PauseIcon weight="fill" aria-hidden="true" />
            ) : (
              <PlayIcon weight="fill" aria-hidden="true" />
            )}
          </Button>
          <input
            type="range"
            aria-label={t().player.position}
            aria-valuetext={clock(player.time)}
            min={0}
            max={length}
            step={1}
            value={player.time}
            disabled={!player.ready}
            onChange={(e) => player.seek(e.target.valueAsNumber)}
            className="focus-visible:outline-ring min-w-0 flex-1 cursor-pointer rounded-sm focus-visible:outline-2 disabled:cursor-default"
            style={
              {
                '--share': length > 0 ? player.time / length : 0,
              } as CSSProperties
            }
          />
          <span className="flex gap-1.5 text-xs whitespace-nowrap tabular-nums">
            <span>{clock(player.time)}</span>
            <span className="text-muted-foreground">/ {clock(length)}</span>
          </span>
          <Facts className="border-divider flex items-center gap-1 border-l pl-3 whitespace-nowrap">
            <LockSimpleIcon size={14} aria-hidden="true" />
            {t().player.onlyHere}
          </Facts>
        </>
      )}
    </footer>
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
      onClick={() => onPlay(seconds)}
    >
      <PlayIcon weight="fill" aria-hidden="true" />
      {clock(seconds)}
    </Button>
  )
}
