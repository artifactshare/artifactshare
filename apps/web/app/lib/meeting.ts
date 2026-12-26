type Utterance = { start: number; speaker: string; text: string }

export type MeetingRecord = {
  transcript: ReadonlyArray<Utterance>
  notes: string
}

export function recordingClock(seconds: number): string {
  const whole = Math.floor(seconds)
  const hours = Math.floor(whole / 3600)
  const pad = (value: number) => String(value).padStart(2, '0')
  const minutes = Math.floor(whole / 60) % 60
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(whole % 60)}`
    : `${minutes}:${pad(whole % 60)}`
}
