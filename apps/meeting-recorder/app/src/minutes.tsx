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
import { NAMES, rememberAssistant, useAssistants } from './use-assistants'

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

export function useMinutes({ id, work, has_minutes }: Meeting) {
  const [view, setView] = useState<MinutesView>()
  const [failed, setFailed] = useState(false)
  const { queue, flush, error } = useAutosave((minutes: Minutes) =>
    saveMinutes(id, {
      ...tidied(minutes),
      questions: openQuestions(minutes),
    }),
  )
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

  useLoad(`${work.state} ${has_minutes}`, load, noop, noop)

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
      const minutes =
        written && minutesFrom(written.text, meeting, source().carried)
      const next = written && !minutes ? written.version : undefined
      setUnreadable(next)
      setFails(false)
      if (next !== undefined && next !== unreadable) onUnreadable()
      if (!written || !minutes) return
      await takeMinutes(meeting.id, minutes, written)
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

  const askInBrowser = async (assistant: Assistant) => {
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
  const inBrowser = wantsBrowser || assistants.length === 0
  const choices: Assistant[] = inBrowser ? ['claude', 'chatgpt'] : assistants
  const ask = (assistant: Assistant) => {
    if (inBrowser) return askInBrowser(assistant)
    if (!source) return
    rememberAssistant(assistant)
    return minutes.write(assistant, source())
  }
  const { own, known, mustChoose } = sharing.access
  const there =
    own && known.length > 1
      ? `${companyLabel(own, known)} の Artifact Share`
      : 'Artifact Share'
  const label = (assistant: Assistant) => `${NAMES[assistant]} で作る`

  return (
    <section className="flex flex-col items-start gap-4">
      <Heading>議事録を作る</Heading>
      <Lead>
        決まったこと、やること、話したことにまとめます。
        {inBrowser
          ? `文字起こしとメモを、自分だけが見られるファイルとして ${there} に保存し、ブラウザの AI で議事録を作ります。できた議事録は、ここに表示されます。`
          : '文字起こしとメモを、この PC でログイン済みの AI に送ります。'}
        音声は送りません。
      </Lead>
      {work?.state === 'failed' ? (
        <WriteError assistant={work.assistant} />
      ) : (
        hasFailed && (
          <ErrorNote>
            議事録を作り始められませんでした。もう一度お試しください
          </ErrorNote>
        )
      )}
      <div className="flex flex-wrap gap-2">
        {choices.map((assistant, i) => (
          <Button
            key={assistant}
            variant={i === 0 ? 'default' : 'outline'}
            onClick={() => ask(assistant)}
            disabled={
              !source || isSharing(sharing) || (inBrowser && mustChoose)
            }
          >
            {i === 0
              ? sharingLabel(sharing, label(assistant))
              : label(assistant)}
          </Button>
        ))}
        {!inBrowser && (
          <Button variant="ghost" onClick={() => setWantsBrowser(true)}>
            ブラウザの AI で作る
          </Button>
        )}
      </div>
    </section>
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
  const work = minutes.view?.work
  if (work?.state === 'writing')
    return <Writing assistant={work.assistant} onStop={minutes.stop} />
  const redo = async (assistant: Assistant) => {
    if (source) await minutes.write(assistant, source())
  }
  const isEdited = minutes.view?.minutes?.edited
  return (
    <footer className="border-divider flex flex-col gap-3 border-t pt-4">
      {work?.state === 'failed' && <WriteError assistant={work.assistant} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground min-w-0 flex-1 basis-64 text-sm text-pretty">
          {uploads
            ? '直した内容は、Artifact Share のページにも自動で保存します'
            : 'Artifact Share には、自分だけが見られるファイルとして保存します。共有する相手は、そこで選びます'}
        </p>
        <div className="flex flex-wrap gap-2">
          {!isReady && (
            <p className="text-muted-foreground text-sm">
              文字起こしが終わると作り直せます
            </p>
          )}
          {isReady &&
            assistants?.map((assistant) =>
              isEdited ? (
                <Confirm
                  key={assistant}
                  title="議事録を作り直しますか？"
                  details={
                    <p>
                      この議事録で直した内容は消えて、{NAMES[assistant]}{' '}
                      が作る新しい議事録に置き換わります。元に戻せません。
                    </p>
                  }
                  action="作り直す"
                  isDestructive
                  run={() => redo(assistant)}
                >
                  <Button variant="outline" size="sm" disabled={!source}>
                    {NAMES[assistant]} で作り直す
                  </Button>
                </Confirm>
              ) : (
                <Button
                  key={assistant}
                  variant="outline"
                  size="sm"
                  onClick={() => redo(assistant)}
                  disabled={!source}
                >
                  {NAMES[assistant]} で作り直す
                </Button>
              ),
            )}
        </div>
      </div>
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
      label="議事録の作成"
      title={`このあと ${NAMES[assistant]} で議事録を作ります`}
      live
      isWaiting={false}
      action={
        <Button variant="outline" onClick={onStop}>
          中止する
        </Button>
      }
    >
      前回の「{after}
      」の議事録ができたら始めます。ほかの画面に移ってもかまいません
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
      label="議事録の作成"
      title={`${NAMES[assistant]} で議事録を作っています`}
      live
      action={
        <Button variant="outline" onClick={onStop}>
          中止する
        </Button>
      }
    >
      長い会議では数分かかります。ほかの画面に移っても続きます
    </Offer>
  )
}

function WriteError({ assistant }: { assistant: Assistant }) {
  const name = NAMES[assistant]
  return (
    <ErrorNote>
      {name} で議事録を作れませんでした。録音と文字起こしは残っています。{name}{' '}
      にログインしているか、利用上限に達していないかを確認してください
    </ErrorNote>
  )
}

function waitingText(name: string, fails: boolean, isLate: boolean): string {
  if (fails)
    return 'Artifact Share に接続できませんでした。ネットワークを確認してください。自動でやり直します'
  return isLate
    ? `議事録がまだ届いていません。${name} の画面で、指示を送信したか、処理が止まっていないかを確認してください`
    : 'できあがると、ここに自動で表示します。ほかの画面に移ってもかまいません'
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
      label="議事録の受け取り"
      title={`${name} が議事録を作るのを待っています`}
      live
      action={action}
    >
      <span aria-live="polite">{waitingText(name, fails, isLate)}</span>
    </Offer>
  )
}

const REWRITE =
  '議事録を、最初の指示にある見出しと表の形のまま Markdown で書き直して、同じファイルに保存してください。'

export function UnreadableNotice({ id }: { id: number }) {
  return (
    <div role="status">
      <Offer
        label="議事録の読み込み"
        title="議事録を読み込めませんでした"
        action={
          <div className="flex flex-wrap gap-2">
            <CopyButton label="書き直しの指示をコピー" text={() => REWRITE} />
            <Button
              variant="ghost"
              onClick={() =>
                void openShared(id, 'minutes', true).catch(console.error)
              }
            >
              Artifact Share で開く
            </Button>
          </div>
        }
      >
        指示と違う形で書かれていました。書き直しの指示を同じチャットに貼り付けて送信すると、ここに表示されます
      </Offer>
    </div>
  )
}

function Prompt({ text, isMain }: { text: string; isMain: boolean }) {
  return (
    <div className="flex w-full flex-col items-start gap-3">
      <CopyButton
        variant={isMain ? 'default' : 'outline'}
        label="指示をコピー"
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
          会議に戻る
        </Button>
        <h1
          ref={focusOnce}
          tabIndex={-1}
          className="text-2xl leading-(--lh-snug) font-semibold text-pretty outline-none"
        >
          {opened
            ? `${name} で指示を送信してください`
            : `指示を ${name} に貼り付けてください`}
        </h1>
        {opened ? (
          <Lead>
            ブラウザで {name} を開き、入力欄に指示を入れました。送信すると、
            {name} が議事録を作ります。
          </Lead>
        ) : (
          <>
            <ErrorNote>
              ブラウザを開けませんでした。指示をコピーして、{name}{' '}
              に貼り付けて送信してください
            </ErrorNote>
            <Prompt text={request.prompt} isMain />
          </>
        )}
        <p className="text-sm text-pretty">
          初めて使うときは、先に {name} の設定で Artifact Share
          をコネクタに追加してください。
        </p>
        <AskedNotice
          assistant={request.assistant}
          fails={fails}
          action={
            <Button variant="outline" onClick={reopen}>
              {name} をもう一度開く
            </Button>
          }
        />
        {opened && (
          <details className="w-full">
            <summary className="text-muted-foreground hover:text-foreground mb-3 w-fit cursor-pointer rounded-sm text-sm">
              入力欄が空のときは、指示をコピーして貼り付けてください
            </summary>
            <Prompt text={request.prompt} isMain={false} />
          </details>
        )}
      </Page>
    </>
  )
}
