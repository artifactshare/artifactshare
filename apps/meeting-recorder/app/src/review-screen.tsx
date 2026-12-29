import { Button } from '@artifactshare/ui/button'
import { IconButton } from '@artifactshare/ui/icon-button'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@artifactshare/ui/tabs'
import {
  ArrowClockwiseIcon,
  LockSimpleIcon,
  TrashIcon,
} from '@phosphor-icons/react'
import { useState } from 'react'

import {
  type Detail,
  type Meeting,
  type Minutes,
  type Notes,
  type Segment,
  type SharedText,
  type Upload,
  deleteMeeting,
  loadDetail,
  openShared,
  openTodos,
  redoTranscript,
  saveShared,
} from './api'
import { Confirm } from './confirm'
import { FollowField, useFollowed } from './follow'
import {
  duration,
  markdown,
  minutesMarkdown,
  namer,
  plainText,
  startedAt,
  titleOf,
  voicesIn,
} from './format'
import { useLoad } from './hooks'
import {
  AskedScreen,
  MinutesMaker,
  MinutesRedo,
  type Request,
  SaveButton,
  SharingNotice,
  type Source,
  useMinutes,
  useSharing,
} from './minutes'
import { MinutesEditor } from './minutes-editor'
import { hasPage, pageLabel, updatePage, useLookForPage } from './page-sync'
import { EditedNotice, PageState, UploadField } from './pages'
import {
  CopyButton,
  ErrorNote,
  Facts,
  Lead,
  MemoField,
  Page,
  TitleField,
  useNotes,
} from './parts'
import { PlayerBar, usePlayer } from './player'
import { MeetingBar } from './sidebar'
import { Transcript, VoiceNames } from './transcript'

const TABS = { minutes: '議事録', transcript: '文字起こし', memo: 'メモ' }
type Tab = keyof typeof TABS

function useReview(meeting: Meeting, hasPages: boolean) {
  const { notes, change, error } = useNotes(meeting.id)
  const followed = useFollowed(notes)
  const [detail, setDetail] = useState<Detail>()
  const [failed, setFailed] = useState(false)
  const minutes = useMinutes(meeting.id)

  useLoad(
    meeting.id,
    () => loadDetail(meeting.id),
    setDetail,
    () => setFailed(true),
  )

  const title = titleOf({
    id: meeting.id,
    title: notes?.title ?? meeting.title,
  })
  const segments = detail?.segments ?? []
  const voices = voicesIn(segments)

  const written = minutes.view?.minutes ?? undefined
  const document = written && (() => minutesMarkdown(meeting, title, written))
  const source =
    notes && followed && segments.length > 0
      ? () => ({
          transcript: markdown(meeting, title, segments, notes, followed.todos),
          carried: followed.todos,
        })
      : undefined
  const follow = async (part: Pick<Notes, 'follows' | 'title'>) => {
    change(part)
    if (!written) return
    const carried = part.follows
      ? await openTodos(part.follows).catch(() => [])
      : []
    minutes.change((m) => ({
      ...m,
      todos: [...carried, ...m.todos.filter((todo) => todo.since === null)],
    }))
  }
  const hasWords =
    segments.length > 0 || written !== undefined || !!notes?.memo.trim()
  const upload = hasPages && hasWords ? meeting.upload : null
  return {
    notes,
    change,
    error,
    people: [
      '自分',
      ...voices.map((voice, i) => notes?.speakers[i]?.trim() || voice),
      ...(followed?.speakers ?? []),
    ],
    detail,
    setDetail,
    failed,
    minutes,
    title,
    segments,
    voices,
    written,
    document,
    source,
    follow,
    upload,
  }
}

export function ReviewScreen({
  meeting,
  meetings,
  signedIn,
  hasPages,
  pageFails,
  onDeleted,
  onRedone,
}: {
  meeting: Meeting
  meetings: Meeting[]
  signedIn: boolean
  hasPages: boolean
  pageFails: boolean
  onDeleted: () => void
  onRedone: () => Promise<void>
}) {
  const review = useReview(meeting, hasPages)
  const {
    notes,
    change,
    error,
    people,
    detail,
    setDetail,
    failed,
    minutes,
    title,
    segments,
    voices,
    written,
    document,
    source,
    follow,
    upload,
  } = review
  const [request, setRequest] = useState<Request>()
  const [tab, setTab] = useState<Tab>('minutes')
  const sharing = useSharing(signedIn)
  const player = usePlayer(detail?.audio)

  const asked = (next: Request) => {
    player.pause()
    setDetail((loaded) => loaded && { ...loaded, transcript_shared: true })
    setRequest(next)
  }
  useLookForPage(meeting.id, signedIn && hasPage(upload))
  if (request)
    return (
      <AskedScreen request={request} onBack={() => setRequest(undefined)} />
    )

  const nobodySpoke = !written && detail !== undefined && segments.length === 0
  return (
    <>
      <MeetingBar>
        {upload ? (
          <PageState upload={upload} fails={pageFails} signedIn={signedIn}>
            <UploadField
              upload={meeting.upload}
              notes={notes}
              onChange={change}
            />
          </PageState>
        ) : (
          <Whereabouts id={meeting.id} detail={detail} />
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <TabActions
            tab={tab}
            review={review}
            id={meeting.id}
            onRedone={onRedone}
          />
          <DeleteButton
            meeting={meeting}
            title={title}
            detail={detail}
            onDeleted={onDeleted}
          />
          <ShareButton
            meeting={meeting}
            upload={upload}
            document={document}
            detail={detail}
            sharing={sharing}
            signedIn={signedIn}
            onPageSaved={() => !notes?.uploads && change({ uploads: true })}
            onMinutesSaved={() =>
              setDetail(
                (loaded) => loaded && { ...loaded, minutes_shared: true },
              )
            }
          />
        </div>
      </MeetingBar>
      <PageNotices sharing={sharing} upload={upload} />
      <Page className="@container">
        <TitleField
          notes={notes}
          meeting={meeting}
          onChange={(t) => change({ title: t })}
        />
        <Facts className="mt-1">
          {startedAt(meeting.id)}
          {meeting.seconds !== null && `、${duration(meeting.seconds)}`}
        </Facts>
        <FollowField
          meeting={meeting}
          meetings={meetings}
          notes={notes}
          onChange={follow}
        />
        <Tabs
          value={tab}
          onValueChange={(name) => setTab(name as Tab)}
          className="mt-6 gap-6"
        >
          <TabsList>
            {(Object.keys(TABS) as Tab[]).map((name) => (
              <TabsTrigger key={name} value={name} className="px-3">
                {TABS[name]}
              </TabsTrigger>
            ))}
          </TabsList>
          <LoadErrors transcript={failed} minutes={minutes.failed} />
          <TabsContent value="minutes" className="flex flex-col gap-8">
            {written && (
              <WrittenMinutes
                minutes={minutes}
                written={written}
                people={people}
                source={source}
                uploads={hasPages && notes?.uploads === true}
                onPlay={player.playFrom}
              />
            )}
            {!written && segments.length > 0 && (
              <MinutesMaker
                id={meeting.id}
                title={title}
                minutes={minutes}
                sharing={sharing}
                source={source}
                onAsked={asked}
              />
            )}
            {nobodySpoke && <Lead>話し声は見つかりませんでした。</Lead>}
          </TabsContent>
          <TabsContent value="transcript">
            {nobodySpoke && <Lead>話し声は見つかりませんでした。</Lead>}
            <TranscriptTab
              segments={segments}
              voices={voices}
              notes={notes}
              player={player}
              onChange={change}
            />
          </TabsContent>
          <TabsContent value="memo" className="flex flex-col gap-3">
            <MemoField
              notes={notes}
              onChange={(memo) => change({ memo })}
              error={error}
            />
          </TabsContent>
        </Tabs>
      </Page>
      <PlayerBar player={player} length={meeting.seconds ?? 0} />
    </>
  )
}

function Whereabouts({
  id,
  detail,
}: {
  id: number
  detail: Detail | undefined
}) {
  const shared = (['transcript', 'minutes'] as SharedText[]).filter(
    (text) => detail?.[`${text}_shared`],
  )
  return (
    <p className="text-muted-foreground flex min-w-0 items-center gap-1.5 px-2 text-xs">
      {detail && (
        <LockSimpleIcon size={14} className="shrink-0" aria-hidden="true" />
      )}
      <span className="truncate">
        {detail && shared.length === 0 && 'この PC だけにあります'}
        {shared.map((text, i) => (
          <span key={text}>
            {i > 0 && 'と'}
            <button
              type="button"
              className="text-link hover:text-link-hover cursor-pointer underline underline-offset-3"
              onClick={() => openShared(id, text).catch(console.error)}
            >
              {TABS[text]}
            </button>
          </span>
        ))}
        {shared.length > 0 && 'は Artifact Share にもあります'}
      </span>
    </p>
  )
}

function RedoButton({
  id,
  onRedone,
}: {
  id: number
  onRedone: () => Promise<void>
}) {
  return (
    <Confirm
      title="録音から文字起こしをやり直しますか？"
      details={
        <>
          <p>
            いまのアプリで、最初から文字にします。以前の版で録音した会議は、前より正確になることがあります。
          </p>
          <p>
            終わると、いまの文字起こしと入れ替わります。途中でやめれば元に戻せます。相手の名前、メモ、議事録は残ります。
          </p>
        </>
      }
      action="文字起こしをやり直す"
      failure="始められませんでした。もう一度お試しください"
      run={async () => {
        await redoTranscript(id)
        await onRedone()
      }}
    >
      <Button variant="ghost" size="sm" className="text-muted-foreground">
        <ArrowClockwiseIcon aria-hidden="true" />
        やり直す
      </Button>
    </Confirm>
  )
}

function DeleteButton({
  meeting,
  title,
  detail,
  onDeleted,
}: {
  meeting: Meeting
  title: string
  detail: Detail | undefined
  onDeleted: () => void
}) {
  return (
    <Confirm
      hint="削除"
      title={`「${title}」を削除しますか？`}
      details={
        <>
          <p>
            音声、文字起こし、メモ、議事録をこの PC
            から消します。元に戻せません。
          </p>
          {detail &&
            (detail.transcript_shared ||
              detail.minutes_shared ||
              hasPage(meeting.upload)) && (
              <p>Artifact Share に保存したものは残ります。</p>
            )}
        </>
      }
      action="削除する"
      isDestructive
      failure="削除できませんでした。もう一度お試しください"
      run={async () => {
        await deleteMeeting(meeting.id)
        onDeleted()
      }}
    >
      <IconButton icon={TrashIcon} size="md" aria-label="削除" />
    </Confirm>
  )
}

function WrittenMinutes({
  minutes,
  written,
  people,
  source,
  uploads,
  onPlay,
}: {
  minutes: ReturnType<typeof useMinutes>
  written: Minutes
  people: string[]
  source: (() => Source) | undefined
  uploads: boolean
  onPlay: (seconds: number) => void
}) {
  return (
    <>
      {minutes.unsaved && (
        <ErrorNote>
          直した内容を保存できませんでした。PC の空き容量を確かめてください
        </ErrorNote>
      )}
      <MinutesEditor
        minutes={written}
        people={people}
        locked={minutes.view?.work.state === 'writing'}
        onChange={minutes.change}
        onPlay={onPlay}
      />
      <MinutesRedo minutes={minutes} source={source} uploads={uploads} />
    </>
  )
}

function LoadErrors({
  transcript,
  minutes,
}: {
  transcript: boolean
  minutes: boolean
}) {
  return (
    <>
      {transcript && (
        <ErrorNote>
          文字起こしを読み込めませんでした。アプリを開き直してください
        </ErrorNote>
      )}
      {minutes && (
        <ErrorNote>
          議事録を読み込めませんでした。アプリを開き直してください
        </ErrorNote>
      )}
    </>
  )
}

function SavePageButton({
  meeting,
  upload,
  sharing,
  signedIn,
  isMain,
  onSaved,
}: {
  meeting: Meeting
  upload: Upload
  sharing: ReturnType<typeof useSharing>
  signedIn: boolean
  isMain: boolean
  onSaved: () => void
}) {
  const isKept = hasPage(upload) && !upload.on
  const isThere = isKept || ['current', 'edited'].includes(upload.page)
  return (
    <SaveButton
      id={meeting.id}
      sharing={sharing}
      variant={isMain ? 'default' : 'outline'}
      label={pageLabel(upload, signedIn)}
      save={() => (isThere ? Promise.resolve(true) : updatePage(meeting, true))}
      onSaved={() => !isKept && onSaved()}
    />
  )
}

function SaveMinutesButton({
  id,
  sharing,
  isShared,
  document,
  onSaved,
}: {
  id: number
  sharing: ReturnType<typeof useSharing>
  isShared: boolean
  document: () => string
  onSaved: () => void
}) {
  return (
    <SaveButton
      id={id}
      sharing={sharing}
      label={isShared ? 'Artifact Share で開く' : 'Artifact Share に保存'}
      save={() => saveShared(id, 'minutes', document())}
      onSaved={({ edited }) => {
        onSaved()
        if (edited) sharing.tellEdited()
      }}
    />
  )
}

function TranscriptTab({
  segments,
  voices,
  notes,
  player,
  onChange,
}: {
  segments: Segment[]
  voices: string[]
  notes: Notes | undefined
  player: ReturnType<typeof usePlayer>
  onChange: (part: Pick<Notes, 'speakers'>) => void
}) {
  const playing = segments.findLast((s) => s.start <= player.time)
  return (
    <>
      {notes && (
        <VoiceNames
          voices={voices}
          isHeard={(voice) =>
            voices.length === 1 || segments.some((s) => s.speaker === voice)
          }
          names={notes.speakers}
          onChange={(speakers) => onChange({ speakers })}
        />
      )}
      <Transcript
        segments={segments}
        nameOf={namer(segments, notes?.speakers ?? [])}
        playing={player.started ? playing : undefined}
        onPlay={player.playFrom}
      />
    </>
  )
}

function ShareButton({
  meeting,
  upload,
  document,
  detail,
  sharing,
  signedIn,
  onPageSaved,
  onMinutesSaved,
}: {
  meeting: Meeting
  upload: Upload | null
  document: (() => string) | undefined
  detail: Detail | undefined
  sharing: ReturnType<typeof useSharing>
  signedIn: boolean
  onPageSaved: () => void
  onMinutesSaved: () => void
}) {
  if (upload)
    return (
      <SavePageButton
        meeting={meeting}
        upload={upload}
        sharing={sharing}
        signedIn={signedIn}
        isMain={document !== undefined}
        onSaved={onPageSaved}
      />
    )
  if (!document) return null
  return (
    <SaveMinutesButton
      id={meeting.id}
      sharing={sharing}
      isShared={detail?.minutes_shared === true}
      document={document}
      onSaved={onMinutesSaved}
    />
  )
}

function TabActions({
  tab,
  review: { title, segments, notes, document },
  id,
  onRedone,
}: {
  tab: Tab
  review: ReturnType<typeof useReview>
  id: number
  onRedone: () => Promise<void>
}) {
  if (tab === 'minutes' && document)
    return <CopyButton icon label="議事録をコピー" text={document} />
  if (tab !== 'transcript') return null
  return (
    <>
      <RedoButton id={id} onRedone={onRedone} />
      <CopyButton
        icon
        label="文字起こしをコピー"
        text={() => plainText(title, segments, notes)}
        disabled={segments.length === 0}
      />
    </>
  )
}

function PageNotices({
  sharing,
  upload,
}: {
  sharing: ReturnType<typeof useSharing>
  upload: Upload | null
}) {
  return (
    <div className="flex shrink-0 flex-col gap-2 px-3 not-empty:py-3">
      <SharingNotice sharing={sharing} />
      {upload?.on && upload.page === 'edited' && <EditedNotice />}
    </div>
  )
}
