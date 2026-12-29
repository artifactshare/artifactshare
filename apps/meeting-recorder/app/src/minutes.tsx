import { Button } from '@artifactshare/ui/button'
import { ArrowLeftIcon } from '@phosphor-icons/react'
import { type ComponentProps, useRef, useState } from 'react'

import {
  type Assistant,
  type Minutes,
  type MinutesView,
  type Todo,
  askAssistant,
  cancelSignIn,
  finishSignIn,
  loadAssistants,
  loadMinutes,
  openShared,
  saveMinutes,
  saveShared,
  startSignIn,
  stopMinutes,
  writeMinutes,
} from './api'
import { minutesRequest, tidied, writingRequest } from './format'
import { useLoad, useOnLeave, usePolling } from './hooks'
import { Confirm } from './confirm'
import { EditedNotice } from './pages'
import {
  CopyButton,
  ErrorNote,
  Facts,
  Heading,
  Lead,
  Offer,
  Page,
  useAutosave,
} from './parts'
import { MeetingBar } from './sidebar'

const NAMES: Record<Assistant, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
}
const POLL_MS = 1000

export type Source = { transcript: string; carried: Todo[] }
export type Request = { assistant: Assistant; prompt: string; opened: boolean }

export function useMinutes(id: number) {
  const [view, setView] = useState<MinutesView>()
  const [failed, setFailed] = useState(false)
  const { queue, flush, error } = useAutosave((minutes: Minutes) =>
    saveMinutes(id, tidied(minutes)),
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
  const writing = view?.work.state === 'writing'
  usePolling(load, writing ? POLL_MS : undefined, () => {
    turn.current += 1
  })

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
    if (!now?.minutes || now.work.state === 'writing') return
    turn.current += 1
    const minutes = { ...update(now.minutes), edited: true }
    show({ ...now, minutes })
    queue(minutes)
  }
  return {
    view,
    failed,
    unsaved: error !== undefined,
    change,
    write: (assistant: Assistant, { transcript, carried }: Source) =>
      act(() =>
        writeMinutes(
          id,
          assistant,
          writingRequest(transcript, carried),
          carried,
        ),
      ),
    stop: () => act(() => stopMinutes(id)),
  }
}

type Sharing =
  | {
      step:
        | 'idle'
        | 'opening'
        | 'saving'
        | 'sign-in-failed'
        | 'save-failed'
        | 'edited'
    }
  | { step: 'signing-in'; code: string }

export function useSharing(signedIn: boolean) {
  const [state, setState] = useState<Sharing>({ step: 'idle' })
  const turn = useRef(0)
  useOnLeave(() => {
    turn.current += 1
    void cancelSignIn()
  })

  const share = async <T,>(save: () => Promise<T>): Promise<T | undefined> => {
    const mine = ++turn.current
    const givenUp = () => turn.current !== mine
    if (!signedIn) {
      setState({ step: 'opening' })
      try {
        const code = await startSignIn()
        if (givenUp()) return
        setState({ step: 'signing-in', code })
        await finishSignIn()
      } catch (e) {
        console.error(e)
        if (!givenUp()) setState({ step: 'sign-in-failed' })
        return
      }
      if (givenUp()) return
    }
    setState({ step: 'saving' })
    try {
      const saved = await save()
      if (givenUp()) return
      setState({ step: 'idle' })
      return saved
    } catch (e) {
      console.error(e)
      if (!givenUp()) setState({ step: 'save-failed' })
    }
  }
  const giveUp = () => {
    turn.current += 1
    void cancelSignIn()
    setState({ step: 'idle' })
  }
  const tellEdited = () => setState({ step: 'edited' })
  return { state, share, giveUp, tellEdited }
}

function useAssistants(): Assistant[] | undefined {
  const [assistants, setAssistants] = useState<Assistant[]>()
  useLoad('assistants', loadAssistants, setAssistants, () => setAssistants([]))
  return assistants
}

type SharingWork = ReturnType<typeof useSharing>

export function SharingNotice({ sharing }: { sharing: SharingWork }) {
  switch (sharing.state.step) {
    case 'signing-in': {
      const { code } = sharing.state
      return (
        <Offer
          label="Artifact Share へのログイン"
          title="ブラウザで許可してください"
          live
          action={
            <>
              <p className="text-lg font-semibold tracking-wider tabular-nums">{`${code.slice(0, 4)}-${code.slice(4)}`}</p>
              <Button variant="outline" onClick={sharing.giveUp}>
                やめる
              </Button>
            </>
          }
        >
          Artifact Share
          の画面に、右のコードが出ていることを確かめて許可します。初めての PC
          では「新しいクライアントを作成」を選びます
        </Offer>
      )
    }
    case 'sign-in-failed':
      return (
        <ErrorNote>
          Artifact Share にログインできませんでした。もう一度お試しください
        </ErrorNote>
      )
    case 'save-failed':
      return (
        <ErrorNote>
          Artifact Share
          に保存できませんでした。ネットワークを確かめて、もう一度お試しください
        </ErrorNote>
      )
    case 'edited':
      return <EditedNotice />
    case 'idle':
    case 'opening':
    case 'saving':
      return null
  }
}

const isBusy = ({ state }: SharingWork) =>
  ['opening', 'signing-in', 'saving'].includes(state.step)

function sharingLabel({ state }: SharingWork, label: string): string {
  return state.step === 'saving'
    ? '保存しています'
    : state.step === 'opening'
      ? 'ブラウザを開いています'
      : label
}

export function SaveButton<T>({
  id,
  sharing,
  variant,
  label,
  save,
  onSaved,
}: {
  id: number
  sharing: SharingWork
  variant?: ComponentProps<typeof Button>['variant']
  label: string
  save: () => Promise<T>
  onSaved: (saved: T) => void
}) {
  const open = async () => {
    const saved = await sharing.share(save)
    if (!saved) return
    onSaved(saved)
    await openShared(id, 'minutes').catch(console.error)
  }
  return (
    <Button
      variant={variant}
      size="sm"
      className="ml-1"
      onClick={open}
      disabled={isBusy(sharing)}
    >
      <span aria-live="polite">{sharingLabel(sharing, label)}</span>
    </Button>
  )
}

export function MinutesMaker({
  id,
  title,
  minutes,
  sharing,
  source,
  onAsked,
}: {
  id: number
  title: string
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
    const saved = await sharing.share(() =>
      saveShared(id, 'transcript', transcript),
    )
    if (!saved) return
    const { url } = saved
    const prompt = minutesRequest(title, url, carried)
    const opened = await askAssistant(assistant, prompt).then(
      () => true,
      () => false,
    )
    onAsked({ assistant, prompt, opened })
  }
  const inBrowser = wantsBrowser || assistants.length === 0
  const choices: Assistant[] = inBrowser ? ['claude', 'chatgpt'] : assistants
  const ask = (assistant: Assistant) =>
    inBrowser
      ? askInBrowser(assistant)
      : source && minutes.write(assistant, source())
  const label = (assistant: Assistant) =>
    `${NAMES[assistant]} ${inBrowser ? 'に頼む' : 'で作る'}`

  return (
    <section className="flex flex-col items-start gap-4">
      <Heading>議事録を作る</Heading>
      <Lead>
        決まったこと、やること、話したことにまとめます。
        {inBrowser
          ? '文字起こしとメモを、自分だけが見られるファイルとして Artifact Share に保存し、ブラウザの AI に頼みます。'
          : '文字起こしとメモを、この PC でログイン済みの AI に送ります。'}
        音声は送りません。
      </Lead>
      {work?.state === 'failed' && <WriteError assistant={work.assistant} />}
      <div className="flex flex-wrap gap-2">
        {choices.map((assistant, i) => (
          <Button
            key={assistant}
            variant={i === 0 ? 'default' : 'outline'}
            onClick={() => ask(assistant)}
            disabled={!source || isBusy(sharing)}
          >
            {i === 0
              ? sharingLabel(sharing, label(assistant))
              : label(assistant)}
          </Button>
        ))}
        {!inBrowser && (
          <Button variant="ghost" onClick={() => setWantsBrowser(true)}>
            ブラウザの AI に頼む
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
}: {
  minutes: ReturnType<typeof useMinutes>
  source: (() => Source) | undefined
  uploads: boolean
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
            ? '直した内容は、Artifact Share のページにも自動で保存します。共有する相手は、そこで選びます'
            : 'Artifact Share には、自分だけが見られるファイルとして保存します。共有する相手は、そこで選びます'}
        </p>
        <div className="flex flex-wrap gap-2">
          {assistants?.map((assistant) =>
            isEdited ? (
              <Confirm
                key={assistant}
                title="議事録を作り直しますか？"
                details={
                  <p>
                    直した内容は消えて、{NAMES[assistant]}{' '}
                    が書く新しい議事録に入れ替わります。元に戻せません。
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

function Writing({
  assistant,
  onStop,
}: {
  assistant: Assistant
  onStop: () => void
}) {
  return (
    <Offer
      label="議事録づくり"
      title={`${NAMES[assistant]} が議事録を書いています`}
      live
      action={
        <Button variant="outline" onClick={onStop}>
          やめる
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
      {name} で議事録を作れませんでした。{name}{' '}
      にログインしているか、使える量が残っているかを確かめてください
    </ErrorNote>
  )
}

export function AskedScreen({
  request,
  onBack,
}: {
  request: Request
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
        <h1 className="text-2xl leading-(--lh-snug) font-semibold text-pretty">
          {opened
            ? `${name} を開きました。依頼を送信してください`
            : `依頼を ${name} に貼り付けてください`}
        </h1>
        {opened ? (
          <Lead>
            入力欄に次の依頼が入っています。空のときは、コピーして貼り付けてください。
          </Lead>
        ) : (
          <ErrorNote>
            ブラウザを開けませんでした。次の依頼をコピーして、{name}{' '}
            に貼り付けてください
          </ErrorNote>
        )}
        <pre className="bg-muted max-h-72 w-full overflow-auto rounded-[var(--r-md)] p-4 font-sans text-sm leading-(--lh-prose) whitespace-pre-wrap">
          {request.prompt}
        </pre>
        <div className="flex flex-wrap gap-2">
          <CopyButton
            variant="default"
            label="依頼をコピー"
            text={() => request.prompt}
          />
          <Button variant="outline" onClick={reopen}>
            {name} をもう一度開く
          </Button>
        </div>
        <Facts>
          {name} が文字起こしを読めないときは、{name} の設定で Artifact Share
          をコネクタに追加してください。
        </Facts>
      </Page>
    </>
  )
}
