import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

import type { Language } from './i18n/language.ts'
import { records } from './i18n/records.ts'

type Status =
  | { state: 'empty' | 'interrupted' | 'recorded' | 'transcribed' }
  | {
      state: 'recording'
      seconds: number
      mic_level: number
      system_level: number
    }
  | { state: 'transcribing'; progress: number }

export type Meeting = {
  id: number
  title: string
  seconds: number | null
  status: Status
  remaining_seconds: number | null
  failure: string | null
  english: English | null
  has_previous: boolean
  has_begun: boolean
  follows: number | null
  minutes_by: Assistant | null
  has_minutes: boolean
  work: MinutesView['work']
  upload: Upload | null
  planned: string | null
}

// agent-allow(comment): what becomes of the utterances in English that the transcript still lacks. `waiting`: the
// download stopped, and the next try comes by itself.
export type English =
  | { state: 'downloading'; share: number }
  | { state: 'waiting' | 'reading' | 'failed' }

export const getsEnglish = ({ english }: Meeting) =>
  english !== null && english.state !== 'failed'

export type Spoken = 'auto' | 'japanese' | 'english'

export type PlannedEvent = {
  id: string
  title: string
  start: number
  end: number
}

export type Calendar =
  | { state: 'unavailable' }
  | { state: 'off'; expired: boolean }
  | {
      state: 'on'
      account: string | null
      events: PlannedEvent[]
      failed: boolean
    }

type Planned = { is: 'current' } | { is: 'not' } | { is: 'event'; id: string }

export type Upload = {
  on: boolean
  // agent-allow(comment): the Rust side decides. `old`: the texts on this PC changed since. `edited`: changed on the
  // site, which keeps its text. `gone`: deleted there or given away. `unsure`: sent, but no answer came.
  page: 'none' | 'unsure' | 'old' | 'current' | 'edited' | 'gone'
  stamp: string
  has_files: boolean
  company: Company | null
}

export type Company = {
  id: string
  name: string
  email: string
  signed_in: boolean
  outdated: boolean
  has_pages: boolean
}

export type ModelState =
  | { state: 'downloading' | 'waiting'; share: number }
  | { state: 'ready' }

export type Setup = {
  model: ModelState
  english_model: ModelState | { state: 'missing' }
  mic_heard: boolean
  version: string
  update:
    | 'unchecked'
    | 'checking'
    | 'downloading'
    | 'latest'
    | 'failed'
    | 'waiting'
    | 'ready'
  companies: Company[]
}

export const isSetUp = ({ model, mic_heard }: Setup) =>
  model.state === 'ready' && mic_heard

export type Notes = {
  title: string
  memo: string
  speakers: string[]
  follows: number | null
  title_of_earlier: boolean
  company_of_earlier: boolean
  minutes_by: Assistant | null
  uploads: boolean
}

export type Segment = {
  source: 'mic' | 'system'
  start: number
  end: number
  speaker?: number | null
  text: string
  unread?: boolean
}

export type Detail = {
  notes: Notes
  segments: Segment[]
  audio: string
  transcript_shared: boolean
  minutes_shared: boolean
}

export type Assistant =
  | 'claude'
  | 'chatgpt'
  | 'antigravity'
  | 'grok'
  | 'opencode'
export type SharedText = 'transcript' | 'minutes'

export type Todo = {
  what: string
  who: string
  due: string
  at: string | null
  key: string
  done: boolean
  done_in: number | null
  since: number | null
}

export type Question = {
  ask: string
  at: string | null
  was: string
  todo: { key: string; part: 'who' | 'due' } | null
  answers: string[]
}

export type Minutes = {
  overview: string
  decisions: { text: string; at: string | null }[]
  todos: Todo[]
  topics: { title: string; points: string[]; at: string | null }[]
  questions: Question[]
  edited: boolean
}
export type MinutesView = {
  work:
    | { state: 'idle' }
    | { state: 'writing' | 'revising' | 'failed'; assistant: Assistant }
  minutes: Minutes | null
}

export const isBusy = ({ state }: MinutesView['work']) =>
  state === 'writing' || state === 'revising'

export type Notice =
  | { kind: 'started'; app: 'zoom' | 'teams' | 'browser' }
  | { kind: 'ending' }

export type Recording = Meeting & {
  status: Extract<Status, { state: 'recording' }>
}

export const isRecording = (meeting: Meeting): meeting is Recording =>
  meeting.status.state === 'recording'

export const loadNotice = () => invoke<Notice | null>('notice')
export const answerNotice = (accept: boolean) =>
  invoke<void>('answer_notice', { accept })
export const listMeetings = () => invoke<Meeting[]>('meetings')
export const loadSetup = () => invoke<Setup>('setup')
export const tryRecording = () => invoke<boolean>('try_recording')
export const openMicSettings = () => invoke<void>('open_mic_settings')
export const checkUpdate = () => invoke<void>('check_update')
export const updateApp = () => invoke<void>('update')
const subscribeTo = (event: string) => (show: () => void) => {
  const stop = listen(event, show)
  return () => void stop.then((unlisten) => unlisten())
}
export const onNewMeeting = subscribeTo('new-meeting')
export const onUpdateCheck = subscribeTo('update-check')
export const startMeeting = (planned: Planned) =>
  invoke<number>('start', { planned })
export const loadCalendar = () => invoke<Calendar>('calendar')
export const connectCalendar = () => invoke<void>('connect_calendar')
export const cancelCalendar = () => invoke<void>('cancel_calendar')
export const disconnectCalendar = () => invoke<void>('disconnect_calendar')
export const stopMeeting = (id: number) => invoke<void>('stop', { id })
export const loadNotes = (id: number) => invoke<Notes>('notes', { id })
export const saveNotes = (id: number, notes: Notes) =>
  invoke<void>('save_notes', { id, notes })
export const retryTranscript = (id: number) => invoke<void>('retry', { id })
export const redoTranscript = (id: number, spoken: Spoken) =>
  invoke<void>('redo', { id, spoken })
export const takeBackTranscript = (id: number) =>
  invoke<void>('go_back', { id })
export const deleteMeeting = (id: number) => invoke<void>('delete', { id })

export const signIn = () => invoke<Company | null>('sign_in')
export const cancelSignIn = () => invoke<void>('cancel_sign_in')
export const signOut = (company: string) =>
  invoke<void>('sign_out', { company })
export const chooseCompany = (id: number, company: string) =>
  invoke<void>('choose_company', { id, company })
export const follow = (id: number, earlier: number | null) =>
  invoke<void>('follow', { id, earlier })
export const deleteMeetings = (company: string) =>
  invoke<void>('delete_meetings', { company })
export const saveShared = (id: number, text: SharedText, markdown: string) =>
  invoke<{ url: string; edited: boolean }>('save_shared', {
    id,
    text,
    markdown,
  })
type PageMeeting = {
  started_at: string
  seconds: number
  transcript: { start: number; speaker: string; text: string }[]
  notes: string
  app_data: { version: 1; follows: number | null; minutes: Minutes | null }
}
export type Written = { version: string; text: string }
export const loadMinutesThere = (id: number) =>
  invoke<Written | null>('minutes_there', { id })
export const takeMinutes = (
  id: number,
  minutes: Minutes,
  carried: Todo[],
  { version, text }: Written,
) =>
  invoke<void>('take_minutes', {
    id,
    minutes,
    carried,
    version,
    markdown: text,
  })
export const loadPageStamp = (id: number) =>
  invoke<string>('page_stamp', { id })
export const savePage = (page: {
  id: number
  markdown: string
  meeting: PageMeeting
  stamp: string
  again: boolean
}) => invoke<void>('save_page', page)
export const lookForPage = (id: number) => invoke<void>('look_for_page', { id })
export type Destination = {
  project_id: string
  name: string
  base_visibility: 'workspace' | 'private'
  has_guests: boolean
  slack_channel: string | null
  can_post: boolean
}
export type Places = {
  destinations: Destination[]
  place: { visibility: string; project_id: string | null } | null
  usual: string | null
}
export const loadPlaces = (id: number) => invoke<Places>('places', { id })
export const chooseProjects = (id: number) =>
  invoke<void>('choose_projects', { id })
export type Moved = 'done' | 'not-allowed' | 'elsewhere' | 'gone'
export const shareWith = (
  id: number,
  project: string | null,
  notify: boolean,
) => invoke<Moved>('share_with', { id, project, notify })

export const openShared = (id: number, text: SharedText, hasMinutes = false) =>
  invoke<void>('open_shared', { id, text, hasMinutes })

export const loadAssistants = () => invoke<Assistant[]>('assistants')
// agent-allow(comment): a to-do changes the minutes of other meetings too, so nothing is read before the last change is kept
let kept: Promise<unknown> = Promise.resolve()
export const loadMinutes = async (id: number) => {
  await kept
  return invoke<MinutesView>('minutes', { id })
}
export const writeMinutes = (
  id: number,
  assistant: Assistant,
  request: string,
  carried: Todo[],
  isQueued: boolean,
) =>
  invoke<void>('write_minutes', { id, assistant, request, carried, isQueued })
export const reviseMinutes = (
  id: number,
  assistant: Assistant,
  request: string,
) => invoke<string | null>('revise_minutes', { id, assistant, request })
export const openTodos = async (earlier: number, id: number) => {
  await kept
  return invoke<Todo[]>('open_todos', { earlier, id })
}
export const saveMinutes = (id: number, minutes: Minutes, seen: Todo[]) => {
  const saving = invoke<void>('save_minutes', { id, minutes, seen })
  kept = saving.catch(() => {})
  return saving
}
export const stopMinutes = (id: number) => invoke<void>('stop_minutes', { id })

export const downloadEnglish = () => invoke<void>('download_english')

export type AssistantWay = {
  assistant: Assistant
  model: string | null
  command: string
  last: { model: string | null; effort: string | null } | null
}
export type MissingAssistant = {
  assistant: Assistant
  need: 'install' | 'update' | 'signin' | 'model'
  command: string | null
}
export type AssistantWays = {
  ready: AssistantWay[]
  missing: MissingAssistant[]
}
export const loadAssistantWays = () => invoke<AssistantWays>('assistant_ways')
export const openAssistantGuide = (assistant: Assistant) =>
  invoke<void>('open_assistant_guide', { assistant })

export type AgentSkill = {
  agents: string[]
  installed: boolean
  places: {
    agents: string[]
    file: string
    holds: 'nothing' | 'ours' | 'other'
  }[]
  text: string
}
export const loadAgentSkill = () => invoke<AgentSkill>('agent_skill')
export const installAgentSkill = () => invoke<void>('install_agent_skill')
export const removeAgentSkill = () => invoke<void>('remove_agent_skill')

export const askAssistant = (assistant: Assistant, prompt: string) =>
  invoke<void>('ask_assistant', { assistant, prompt })

export async function loadDetail(id: number): Promise<Detail> {
  const detail = await invoke<Omit<Detail, 'audio'>>('detail', { id })
  const segments = detail.segments.map((segment) =>
    segment.unread ? { ...segment, text: records().unread } : segment,
  )
  return {
    ...detail,
    segments,
    audio: convertFileSrc(String(id), 'meeting-audio'),
  }
}

export const loadLanguage = () => invoke<Language>('language')
export const chooseLanguage = (language: Language) =>
  invoke<void>('choose_language', { language })
