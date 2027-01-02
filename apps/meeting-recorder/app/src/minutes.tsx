import { Button } from '@artifactshare/ui/button'
import { ArrowLeftIcon } from '@phosphor-icons/react'
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react'

import {
  type Assistant,
  type Meeting,
  type Minutes,
  type MinutesView,
  type Todo,
  askAssistant,
  isBusy,
  loadMinutes,
  loadMinutesThere,
  openShared,
  reviseMinutes,
  saveMinutes,
  saveShared,
  stopMinutes,
  takeMinutes,
  writeMinutes,
} from './api'
import {
  minutesFrom,
  minutesRequest,
  revisionRequest,
  pageOf,
  tidied,
  writingRequest,
} from './format'
import { focusOnce, useLoad, usePolling, useStaysTrue } from './hooks'
import { companyLabel } from './companies'
import { Confirm } from './confirm'
import { OtherWays } from './other-ways'
import {
  CopyButton,
  ErrorNote,
  Heading,
  Lead,
  Offer,
  Page,
  useAutosave,
} from './parts'
import {
  type SharingWork,
  isBusy as isSharing,
  sharingLabel,
} from './use-sharing'
import { openQuestions } from './questions'
import { type Change, changedSections } from './revisions'
import { MeetingBar } from './sidebar'
import { NAMES, useAssistants } from './use-assistants'
import { records } from './i18n/records.ts'
import { t } from './i18n/text.ts'

const POLL_MS = 1000
const POLL_THERE_MS = 10_000
const LATE_MS = 10 * 60_000

const noop = () => {}

type Revised =
  | { state: 'stopped' }
  | { state: 'failed' }
  | { state: 'answered'; say: string; change: Change | undefined }

export type Source = { transcript: string; carried: Todo[] }
export type Request = { assistant: Assistant; prompt: string; opened: boolean }

export function useMinutes(
  { id, work, has_minutes }: Meeting,
  meetings: Meeting[],
) {
  const [view, setView] = useState<MinutesView>()
  const [failed, setFailed] = useState(false)
  const seen = useRef<Todo[]>([])
  const { queue, flush, error } = useAutosave(async (minutes: Minutes) => {
    const next = { ...tidied(minutes), questions: openQuestions(minutes) }
    await saveMinutes(id, next, seen.current)
    seen.current = next.todos
  })
  const turn = useRef(0)
  const latest = useRef<MinutesView>(undefined)
  const show = (next: MinutesView) => {
    latest.current = next
    setView(next)
  }
  const load = async () => {
    const mine = turn.current
    try {
      const next = await loadMinutes(id)
      if (turn.current === mine) {
        show(next)
        seen.current = next.minutes?.todos ?? []
        setFailed(false)
      }
    } catch (e) {
      console.error(e)
      if (turn.current === mine) setFailed(true)
    }
  }
  const isLocked = view !== undefined && isBusy(view.work)
  usePolling(load, isLocked ? POLL_MS : undefined, () => {
    turn.current += 1
  })

  const catchUp = async () => {
    let before: number
    do {
      await flush()
      before = turn.current
      await load()
    } while (turn.current !== before)
  }
  const busy = meetings.filter((meeting) => isBusy(meeting.work))
  useLoad(
    [work.state, has_minutes, ...busy.map((meeting) => meeting.id)].join(),
    catchUp,
    noop,
    noop,
  )

  const act = async (action: () => Promise<void>) => {
    turn.current += 1
    try {
      await flush()
      await action()
    } catch (e) {
      console.error(e)
    }
    await load()
  }
  const change = (update: (minutes: Minutes) => Minutes) => {
    const now = latest.current
    if (!now?.minutes || isBusy(now.work)) return
    turn.current += 1
    const minutes = { ...update(now.minutes), edited: true }
    show({ ...now, minutes })
    queue(minutes)
  }
  return {
    view,
    isLocked,
    failed,
    unsaved: error !== undefined,
    change,
    flush,
    reload: load,
    write: (assistant: Assistant, { transcript, carried }: Source) =>
      act(() =>
        writeMinutes(
          id,
          assistant,
          writingRequest(transcript, carried),
          carried,
          false,
        ),
      ),
    revise: async ({
      assistant,
      transcript,
      words,
      last,
    }: {
      assistant: Assistant
      transcript: string
      words: string
      last: { words: string; say: string } | undefined
    }): Promise<Revised> => {
      let say: string | null | undefined
      let before: Minutes | null | undefined
      await act(async () => {
        before = latest.current?.minutes
        if (!before) return
        const asking = reviseMinutes(
          id,
          assistant,
          revisionRequest(transcript, before, words, last),
        )
        show({ minutes: before, work: { state: 'revising', assistant } })
        say = await asking
      })
      const after = latest.current?.minutes
      if (say === null) return { state: 'stopped' }
      if (say === undefined || !before || !after) return { state: 'failed' }
      const made = { before, after }
      return {
        state: 'answered',
        say,
        change: changedSections(made).length > 0 ? made : undefined,
      }
    },
    stop: () => act(() => stopMinutes(id)),
  }
}

const requests = new Map<number, Request>()

export function useRequest(id: number) {
  const [request, setRequest] = useState(() => requests.get(id))
  const change = (next: Request | undefined) => {
    if (next) requests.set(id, next)
    else requests.delete(id)
    setRequest(next)
  }
  return [request, change] as const
}

export function useMinutesThere({
  meeting,
  source,
  isAsked,
  onTaken,
  onUnreadable,
}: {
  meeting: Meeting
  source: (() => Source) | undefined
  isAsked: boolean
  onTaken: () => Promise<void>
  onUnreadable: () => void
}): { isUnreadable: boolean; fails: boolean } {
  const [unreadable, setUnreadable] = useState<string>()
  const [fails, setFails] = useState(false)
  const busy = useRef(false)
  const look = async () => {
    if (!source || busy.current) return
    busy.current = true
    try {
      const written = await loadMinutesThere(meeting.id)
      const { carried } = source()
      const minutes = written && minutesFrom(written.text, meeting, carried)
      const next = written && !minutes ? written.version : undefined
      setUnreadable(next)
      setFails(false)
      if (next !== undefined && next !== unreadable) onUnreadable()
      if (!written || !minutes) return
      await takeMinutes(meeting.id, minutes, carried, written)
      await onTaken()
    } catch (e) {
      console.error(e)
      setFails(true)
    } finally {
      busy.current = false
    }
  }
  const isOn = source !== undefined
  usePolling(look, isOn && isAsked ? POLL_THERE_MS : undefined)
  const start = useEffectEvent(() => void look())
  // agent-allow(effect): the assistant writes on the site, and the window tells only that the user is back
  useEffect(() => {
    if (!isOn) return
    start()
    const onFocus = () => start()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [isOn])

  return { isUnreadable: unreadable !== undefined, fails }
}

export function MinutesMaker({
  meeting,
  title,
  hasFailed,
  minutes,
  sharing,
  source,
  onAsked,
}: {
  meeting: Meeting
  title: string
  hasFailed: boolean
  minutes: ReturnType<typeof useMinutes>
  sharing: SharingWork
  source: (() => Source) | undefined
  onAsked: (request: Request) => void
}) {
  const assistants = useAssistants()
  const [wantsBrowser, setWantsBrowser] = useState(false)
  const work = minutes.view?.work
  if (!minutes.view || !assistants) return null
  if (work?.state === 'writing')
    return <Writing assistant={work.assistant} onStop={minutes.stop} />

  const [usual, ...others] = assistants
  const error =
    work?.state === 'failed' ? (
      <WriteError assistant={work.assistant} />
    ) : (
      hasFailed && <ErrorNote>{t().write.startFailed}</ErrorNote>
    )
  return (
    <section className="flex flex-col items-start gap-4">
      <Heading>{t().write.title}</Heading>
      {usual && !wantsBrowser ? (
        <InApp
          usual={usual}
          others={others}
          error={error}
          isReady={!!source && !isSharing(sharing)}
          onAsk={(assistant) => source && minutes.write(assistant, source())}
          onBrowser={() => setWantsBrowser(true)}
        />
      ) : (
        <InBrowser
          meeting={meeting}
          title={title}
          error={error}
          sharing={sharing}
          source={source}
          onAsked={onAsked}
          onBack={usual && (() => setWantsBrowser(false))}
        />
      )}
    </section>
  )
}

function InApp({
  usual,
  others,
  error,
  isReady,
  onAsk,
  onBrowser,
}: {
  usual: Assistant
  others: Assistant[]
  error: ReactNode
  isReady: boolean
  onAsk: (assistant: Assistant) => unknown
  onBrowser: () => void
}) {
  const text = t().write
  const name = NAMES[usual]
  return (
    <>
      <Lead>
        {t().common.sentences([text.lead, text.inApp(name), text.noAudio])}
      </Lead>
      {error}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => onAsk(usual)} disabled={!isReady}>
          {text.with(name)}
        </Button>
        <OtherWays
          label={text.otherwise}
          disabled={!isReady}
          ways={[
            ...others.map((assistant) => ({
              label: text.with(NAMES[assistant]),
              run: () => onAsk(assistant),
            })),
            { label: text.withBrowser, run: onBrowser },
          ]}
        />
      </div>
    </>
  )
}

function InBrowser({
  meeting,
  title,
  error,
  sharing,
  source,
  onAsked,
  onBack,
}: {
  meeting: Meeting
  title: string
  error: ReactNode
  sharing: SharingWork
  source: (() => Source) | undefined
  onAsked: (request: Request) => void
  onBack: (() => void) | undefined
}) {
  const ask = async (assistant: Assistant) => {
    if (!source) return
    const { transcript, carried } = source()
    const urls = await sharing.share(async () => {
      const [read, write] = await Promise.all([
        saveShared(meeting.id, 'transcript', transcript),
        saveShared(meeting.id, 'minutes', pageOf(meeting, title)),
      ])
      return { transcript: read.url, minutes: write.url }
    })
    if (!urls) return
    const prompt = minutesRequest(meeting, title, urls, carried)
    const opened = await askAssistant(assistant, prompt).then(
      () => true,
      () => false,
    )
    onAsked({ assistant, prompt, opened })
  }
  const text = t().write
  const { own, known, mustChoose } = sharing.access
  const there =
    own && known.length > 1
      ? text.companyPlace(companyLabel(own, known))
      : 'Artifact Share'
  const isLocked = !source || isSharing(sharing) || mustChoose
  const claude = text.withInBrowser(NAMES.claude)
  return (
    <>
      <Lead>
        {t().common.sentences([text.lead, text.inBrowser(there), text.noAudio])}
      </Lead>
      {error}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => ask('claude')} disabled={isLocked}>
          {sharingLabel(sharing, claude)}
        </Button>
        <Button
          variant="outline"
          onClick={() => ask('chatgpt')}
          disabled={isLocked}
        >
          {text.withInBrowser(NAMES.chatgpt)}
        </Button>
        {onBack && (
          <Button variant="ghost" onClick={onBack}>
            {text.withinApp}
          </Button>
        )}
      </div>
    </>
  )
}

export function MinutesRedo({
  minutes,
  source,
  uploads,
  isReady,
}: {
  minutes: ReturnType<typeof useMinutes>
  source: (() => Source) | undefined
  uploads: boolean
  isReady: boolean
}) {
  const assistants = useAssistants()
  const [asked, setAsked] = useState<Assistant>()
  const buttons = useRef<HTMLDivElement>(null)
  const work = minutes.view?.work
  if (work?.state === 'writing')
    return <Writing assistant={work.assistant} onStop={minutes.stop} />
  const isEdited = minutes.view?.minutes?.edited
  const write = async (assistant: Assistant) => {
    if (source) await minutes.write(assistant, source())
  }
  const redo = (assistant: Assistant) =>
    isEdited ? setAsked(assistant) : write(assistant)
  const [usual, ...others] = assistants ?? []
  return (
    <footer className="border-divider flex flex-col gap-3 border-t pt-4">
      {work?.state === 'failed' && <WriteError assistant={work.assistant} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground min-w-0 flex-1 basis-64 text-sm text-pretty">
          {uploads ? t().write.syncs : t().write.savesPrivately}
        </p>
        <div ref={buttons} className="flex flex-wrap gap-2">
          {!isReady && (
            <p className="text-muted-foreground text-sm">
              {t().write.redoLater}
            </p>
          )}
          {isReady && usual && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => redo(usual)}
                disabled={!source}
              >
                {t().write.redo(NAMES[usual])}
              </Button>
              <OtherWays
                label={t().write.redoOtherwise}
                size="sm"
                disabled={!source}
                ways={others.map((assistant) => ({
                  label: t().write.redo(NAMES[assistant]),
                  run: () => redo(assistant),
                }))}
              />
            </>
          )}
        </div>
      </div>
      {asked && (
        <Confirm
          title={t().write.redoTitle}
          details={<p>{t().write.redoBody(NAMES[asked])}</p>}
          action={t().write.redoAction}
          isDestructive
          run={() => write(asked)}
          onClose={() => setAsked(undefined)}
          focusAfter={() => buttons.current?.querySelector('button')?.focus()}
        />
      )}
    </footer>
  )
}

export function MinutesComing({
  assistant,
  after,
  onStop,
}: {
  assistant: Assistant
  after: string | undefined
  onStop: () => void
}) {
  if (after === undefined)
    return <Writing assistant={assistant} onStop={onStop} />
  return (
    <Offer
      label={t().write.label}
      title={t().write.next(NAMES[assistant])}
      live
      isWaiting={false}
      action={
        <Button variant="outline" onClick={onStop}>
          {t().common.stop}
        </Button>
      }
    >
      {after}
    </Offer>
  )
}

function Writing({
  assistant,
  onStop,
}: {
  assistant: Assistant
  onStop: () => void
}) {
  return (
    <Offer
      label={t().write.label}
      title={t().write.writing(NAMES[assistant])}
      live
      action={
        <Button variant="outline" onClick={onStop}>
          {t().common.stop}
        </Button>
      }
    >
      {t().write.writingHint}
    </Offer>
  )
}

function WriteError({ assistant }: { assistant: Assistant }) {
  return <ErrorNote>{t().write.failed(NAMES[assistant])}</ErrorNote>
}

function waitingText(name: string, fails: boolean, isLate: boolean): string {
  if (fails) return t().write.offline
  return isLate ? t().write.late(name) : t().write.showsHere
}

export function AskedNotice({
  assistant,
  fails,
  action,
}: {
  assistant: Assistant
  fails: boolean
  action: ReactNode
}) {
  const isLate = useStaysTrue(true, LATE_MS)
  const name = NAMES[assistant]
  return (
    <Offer
      label={t().write.receiving}
      title={t().write.waitingFor(name)}
      live
      action={action}
    >
      <span aria-live="polite">{waitingText(name, fails, isLate)}</span>
    </Offer>
  )
}

export function UnreadableNotice({ id }: { id: number }) {
  return (
    <div role="status">
      <Offer
        label={t().write.reading}
        title={t().write.unreadable}
        action={
          <div className="flex flex-wrap gap-2">
            <CopyButton
              label={t().write.copyRewrite}
              text={() => records().rewriteRequest}
            />
            <Button
              variant="ghost"
              onClick={() =>
                void openShared(id, 'minutes', true).catch(console.error)
              }
            >
              {t().write.openThere}
            </Button>
          </div>
        }
      >
        {t().write.unreadableBody}
      </Offer>
    </div>
  )
}

function Prompt({ text, isMain }: { text: string; isMain: boolean }) {
  return (
    <div className="flex w-full flex-col items-start gap-3">
      <CopyButton
        variant={isMain ? 'default' : 'outline'}
        label={t().write.copyRequest}
        text={() => text}
      />
      <pre className="bg-muted max-h-60 w-full overflow-auto rounded-[var(--r-md)] p-4 font-sans text-sm leading-(--lh-prose) whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  )
}

export function AskedScreen({
  request,
  fails,
  onBack,
}: {
  request: Request
  fails: boolean
  onBack: () => void
}) {
  const name = NAMES[request.assistant]
  const [reopened, setReopened] = useState<boolean>()
  const opened = reopened ?? request.opened
  const reopen = () =>
    askAssistant(request.assistant, request.prompt).then(
      () => setReopened(true),
      () => setReopened(false),
    )
  return (
    <>
      <MeetingBar />
      <Page className="flex flex-col items-start gap-4">
        <Button variant="ghost" className="-ml-2.5" onClick={onBack}>
          <ArrowLeftIcon aria-hidden="true" />
          {t().write.back}
        </Button>
        <h1
          ref={focusOnce}
          tabIndex={-1}
          className="text-2xl leading-(--lh-snug) font-semibold text-pretty outline-none"
        >
          {opened ? t().write.send(name) : t().write.paste(name)}
        </h1>
        {opened ? (
          <Lead>{t().write.sendBody(name)}</Lead>
        ) : (
          <>
            <ErrorNote>{t().write.pasteBody(name)}</ErrorNote>
            <Prompt text={request.prompt} isMain />
          </>
        )}
        <p className="text-sm text-pretty">{t().write.firstTime(name)}</p>
        <AskedNotice
          assistant={request.assistant}
          fails={fails}
          action={
            <Button variant="outline" onClick={reopen}>
              {t().write.openAgain(name)}
            </Button>
          }
        />
        {opened && (
          <details className="w-full">
            <summary className="text-muted-foreground hover:text-foreground mb-3 w-fit cursor-pointer rounded-sm text-sm">
              {t().write.emptyField}
            </summary>
            <Prompt text={request.prompt} isMain={false} />
          </details>
        )}
      </Page>
    </>
  )
}
