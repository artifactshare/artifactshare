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
  redoTranscript,
  saveShared,
} from './api'
import type { Access } from './companies'
import { CompanyField } from './company-field'
import { Confirm } from './confirm'
import { useFollowed } from './follow'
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
  AskedNotice,
  AskedScreen,
  MinutesComing,
  MinutesMaker,
  MinutesRedo,
  type Source,
  UnreadableNotice,
  useMinutes,
  useMinutesThere,
  useRequest,
} from './minutes'
import { MinutesEditor } from './minutes-editor'
import {
  hasPage,
  pageLabel,
  pageUpload,
  progressOf,
  updatePage,
  useLookForPage,
} from './page-sync'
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
import { keepFocus } from './keep-focus'
import { PlayerBar, usePlayer } from './player'
import type { Phase } from './minutes-queue'
import { PreviousField } from './previous-field'
import { ProgressBar, TranscriptComing } from './transcript-coming'
import { ShareField } from './share-field'
import { SaveButton, SharingNotice } from './sharing'
import { MeetingBar } from './sidebar'
import { Transcript, VoiceNames } from './transcript'
import { useSharing } from './use-sharing'

const TABS = { minutes: '議事録', transcript: '文字起こし', memo: 'メモ' }
type Tab = keyof typeof TABS

function useReview(meeting: Meeting, access: Access) {
  const { notes, change, flush, reload, error } = useNotes(meeting.id)
  const followed = useFollowed(meeting.id, notes)
  const [detail, setDetail] = useState<Detail>()
  const [failed, setFailed] = useState(false)
  const { stop, ...work } = useMinutes(meeting)
  const minutes = {
    ...work,
    stop: () => {
      change({ minutes_by: null })
      return stop()
    },
  }

  const isReady = meeting.status.state === 'transcribed'
  const readDetail = async () =>
    isReady ? await loadDetail(meeting.id) : undefined
  useLoad(`${meeting.id} ${isReady}`, readDetail, setDetail, () =>
    setFailed(true),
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
  const hasWords =
    segments.length > 0 || written !== undefined || !!notes?.memo.trim()
  const upload = hasWords || !isReady ? pageUpload(meeting, access) : null
  const beforeBelongs = async () => {
    await Promise.all([flush(), minutes.flush()])
  }
  const onBelongs = async () => {
    const [next] = await Promise.all([readDetail(), reload(), minutes.reload()])
    setDetail(next)
  }
  return {
    isReady,
    notes,
    change,
    beforeBelongs,
    onBelongs,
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
    upload,
  }
}

function useAsk(
  meeting: Meeting,
  {
    minutes,
    written,
    detail,
    setDetail,
    source,
    upload,
  }: ReturnType<typeof useReview>,
  signedIn: boolean,
  onSettled: () => void,
) {
  const [request, setRequest] = useRequest(meeting.id)
  const [isShown, setIsShown] = useState(false)
  const isWaiting =
    signedIn &&
    minutes.view?.work.state === 'idle' &&
    !written &&
    detail?.minutes_shared === true
  useLookForPage(
    meeting.id,
    signedIn && hasPage(upload) && written !== undefined,
  )
  const settle = () => {
    setRequest(undefined)
    onSettled()
  }
  const { isUnreadable, fails } = useMinutesThere({
    meeting,
    source: isWaiting ? source : undefined,
    isAsked: request !== undefined,
    onTaken: async () => {
      await minutes.reload()
      settle()
    },
    onUnreadable: settle,
  })
  const ask = (next: NonNullable<typeof request>) => {
    setDetail(
      (loaded) =>
        loaded && { ...loaded, transcript_shared: true, minutes_shared: true },
    )
    setRequest(next)
    setIsShown(true)
  }
  return {
    request: isWaiting ? request : undefined,
    isUnreadable: isWaiting && isUnreadable,
    fails,
    isShown,
    setIsShown,
    ask,
    giveUp: () => setRequest(undefined),
  }
}

function MinutesToCome({
  meeting,
  earlier,
  phase,
  review: { title, minutes, source, written, segments, notes, change },
  sharing,
  asking,
  onAsked,
}: {
  meeting: Meeting
  earlier: Meeting | undefined
  phase: Phase | undefined
  review: ReturnType<typeof useReview>
  sharing: ReturnType<typeof useSharing>
  asking: ReturnType<typeof useAsk>
  onAsked: ReturnType<typeof useAsk>['ask']
}) {
  if (written || segments.length === 0) return null
  if (notes?.minutes_by && (phase === 'waiting' || phase === 'starting'))
    return (
      <MinutesComing
        assistant={notes.minutes_by}
        after={phase === 'waiting' ? earlier && titleOf(earlier) : undefined}
        onStop={() => change({ minutes_by: null })}
      />
    )
  if (asking.request)
    return (
      <AskedNotice
        assistant={asking.request.assistant}
        fails={asking.fails}
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => asking.setIsShown(true)}>
              指示を見る
            </Button>
            <Button variant="ghost" onClick={asking.giveUp}>
              待つのをやめる
            </Button>
          </div>
        }
      />
    )
  return (
    <>
      {asking.isUnreadable && <UnreadableNotice id={meeting.id} />}
      <MinutesMaker
        meeting={meeting}
        hasFailed={phase === 'failed'}
        title={title}
        minutes={minutes}
        sharing={sharing}
        source={source}
        onAsked={onAsked}
      />
    </>
  )
}

export function MeetingScreen({
  meeting,
  meetings,
  access,
  pageFails,
  modelReady,
  hasArrived,
  phase,
  onOpen,
  onDeleted,
  onChanged,
}: {
  meeting: Meeting
  meetings: Meeting[]
  access: Access
  pageFails: boolean
  modelReady: boolean
  hasArrived: boolean
  phase: Phase | undefined
  onOpen: (id: number) => void
  onDeleted: () => void
  onChanged: () => Promise<void>
}) {
  const review = useReview(meeting, access)
  const {
    isReady,
    notes,
    change,
    error,
    people,
    detail,
    failed,
    minutes,
    title,
    segments,
    voices,
    written,
    source,
    upload,
  } = review
  const [tab, setTab] = useState<Tab>('minutes')
  const sharing = useSharing(meeting.id, access)
  const player = usePlayer(detail?.audio)

  const asking = useAsk(meeting, review, access.signedIn, () =>
    setTab('minutes'),
  )
  if (asking.request && asking.isShown)
    return (
      <AskedScreen
        request={asking.request}
        fails={asking.fails}
        onBack={() => asking.setIsShown(false)}
      />
    )

  const comingIn = (where: 'minutes' | 'transcript') => (
    <TranscriptComing
      meeting={meeting}
      notes={notes}
      modelReady={modelReady}
      place={where === 'minutes' && written ? 'above-minutes' : where}
      onChange={change}
      onChanged={onChanged}
    />
  )
  const nobodySpoke = !written && detail !== undefined && segments.length === 0
  return (
    <>
      <TopBar
        meeting={meeting}
        access={access}
        review={review}
        tab={tab}
        sharing={sharing}
        pageFails={pageFails}
        onDeleted={onDeleted}
        onChanged={onChanged}
      />
      <PageNotices
        sharing={sharing}
        upload={upload}
        written={written !== undefined}
      />
      <Page className="@container" title={title} hasArrived={hasArrived}>
        <About
          meeting={meeting}
          meetings={meetings}
          access={access}
          review={review}
          onOpen={onOpen}
          onCompany={asking.giveUp}
          onChanged={onChanged}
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
            {!isReady && comingIn('minutes')}
            {written && (
              <WrittenMinutes
                minutes={minutes}
                written={written}
                people={people}
                source={source}
                uploads={access.hasPages && notes?.uploads === true}
                isReady={isReady}
                onPlay={isReady ? player.playFrom : undefined}
              />
            )}
            <MinutesToCome
              meeting={meeting}
              earlier={meetings.find(({ id }) => id === meeting.follows)}
              phase={phase}
              review={review}
              sharing={sharing}
              asking={asking}
              onAsked={(next) => {
                player.pause()
                asking.ask(next)
              }}
            />
            {nobodySpoke && <Lead>話し声は見つかりませんでした。</Lead>}
          </TabsContent>
          <TabsContent value="transcript">
            {nobodySpoke && <Lead>話し声は見つかりませんでした。</Lead>}
            {!isReady && comingIn('transcript')}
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
      {isReady && <PlayerBar player={player} length={meeting.seconds ?? 0} />}
      <ProgressBar meeting={meeting} onChanged={onChanged} />
    </>
  )
}

function About({
  meeting,
  meetings,
  access,
  review,
  onOpen,
  onCompany,
  onChanged,
}: {
  meeting: Meeting
  meetings: Meeting[]
  access: Access
  review: ReturnType<typeof useReview>
  onOpen: (id: number) => void
  onCompany: () => void
  onChanged: () => Promise<void>
}) {
  const { isReady, notes, change, written, upload } = review
  return (
    <>
      <TitleField
        notes={notes}
        meeting={meeting}
        onChange={(t) => change({ title: t })}
      />
      <Facts className="mt-1">
        {startedAt(meeting.id)}
        {meeting.seconds !== null && `、${duration(meeting.seconds)}`}
      </Facts>
      <PreviousField
        meeting={meeting}
        meetings={meetings}
        access={access}
        notes={notes}
        onOpen={onOpen}
        beforeChange={review.beforeBelongs}
        onChanged={async () => {
          await Promise.all([review.onBelongs(), onChanged()])
        }}
      />
      <CompanyField
        meeting={meeting}
        meetings={meetings}
        access={access}
        beforeChange={review.beforeBelongs}
        onChanged={async () => {
          onCompany()
          await Promise.all([review.onBelongs(), onChanged()])
        }}
      />
      {isReady && access.signedIn && hasPage(upload) && (
        <ShareField
          key={access.own?.id}
          meeting={meeting}
          follows={notes?.follows ?? null}
          hasMinutes={written !== undefined}
          beforeShare={review.beforeBelongs}
        />
      )}
    </>
  )
}

function TopBar({
  meeting,
  access,
  review: {
    isReady,
    notes,
    change,
    detail,
    setDetail,
    title,
    document,
    upload,
  },
  review,
  tab,
  sharing,
  pageFails,
  onDeleted,
  onChanged,
}: {
  meeting: Meeting
  access: Access
  review: ReturnType<typeof useReview>
  tab: Tab
  sharing: ReturnType<typeof useSharing>
  pageFails: boolean
  onDeleted: () => void
  onChanged: () => Promise<void>
}) {
  const canDelete = isReady || meeting.failure !== null
  const canOpen =
    isReady || (upload && ['current', 'edited'].includes(upload.page))
  return (
    <MeetingBar>
      {upload ? (
        <PageState
          upload={upload}
          fails={pageFails}
          access={access}
          transcript={progressOf(meeting)}
          onSave={() => sharing.share(() => updatePage(meeting, true))}
        >
          <UploadField
            meeting={meeting}
            access={access}
            notes={notes}
            onChange={change}
          />
        </PageState>
      ) : (
        <Whereabouts id={meeting.id} detail={detail} isReady={isReady} />
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <TabActions
          tab={tab}
          isReady={isReady}
          review={review}
          id={meeting.id}
          onRedone={onChanged}
        />
        {canDelete && (
          <DeleteButton
            meeting={meeting}
            title={title}
            detail={detail}
            onDeleted={onDeleted}
          />
        )}
        {canOpen && (
          <ShareButton
            meeting={meeting}
            upload={upload}
            document={document}
            detail={detail}
            sharing={sharing}
            onPageSaved={() => !notes?.uploads && change({ uploads: true })}
            onMinutesSaved={() =>
              setDetail(
                (loaded) => loaded && { ...loaded, minutes_shared: true },
              )
            }
          />
        )}
      </div>
    </MeetingBar>
  )
}

function Whereabouts({
  id,
  detail,
  isReady,
}: {
  id: number
  detail: Detail | undefined
  isReady: boolean
}) {
  const shared = (['transcript', 'minutes'] as SharedText[]).filter(
    (text) => detail?.[`${text}_shared`],
  )
  return (
    <p className="text-muted-foreground flex min-w-0 items-center gap-1.5 px-2 text-xs">
      {(detail || !isReady) && (
        <LockSimpleIcon size={14} className="shrink-0" aria-hidden="true" />
      )}
      <span className="truncate">
        {(detail || !isReady) &&
          shared.length === 0 &&
          'この PC だけにあります'}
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
            今のバージョンで、文字起こしを最初からやり直します。前のバージョンで録音した会議は、より正確になることがあります。
          </p>
          <p>
            終わると、新しい文字起こしに置き換わります。途中でも、「前の文字起こしに戻す」で元に戻せます。相手の名前、メモ、議事録は残ります。
          </p>
        </>
      }
      action="文字起こしをやり直す"
      failure="文字起こしを始められませんでした。もう一度お試しください"
      run={async () => {
        await redoTranscript(id)
        await onRedone()
      }}
    >
      <Button
        ref={keepFocus}
        variant="ghost"
        size="sm"
        className="text-muted-foreground"
      >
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
            から削除します。元に戻せません。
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
  isReady,
  onPlay,
}: {
  minutes: ReturnType<typeof useMinutes>
  written: Minutes
  people: string[]
  source: (() => Source) | undefined
  uploads: boolean
  isReady: boolean
  onPlay: ((seconds: number) => void) | undefined
}) {
  return (
    <>
      {minutes.unsaved && (
        <ErrorNote>
          直した内容を保存できませんでした。PC の空き容量を確認してください
        </ErrorNote>
      )}
      <MinutesEditor
        minutes={written}
        people={people}
        locked={minutes.view?.work.state === 'writing'}
        onChange={minutes.change}
        onPlay={onPlay}
      />
      <MinutesRedo
        minutes={minutes}
        source={source}
        uploads={uploads}
        isReady={isReady}
      />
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
  isMain,
  onSaved,
}: {
  meeting: Meeting
  upload: Upload
  sharing: ReturnType<typeof useSharing>
  isMain: boolean
  onSaved: () => void
}) {
  const { signedIn, mustChoose } = sharing.access
  const isKept = hasPage(upload) && !upload.on
  const isThere =
    isKept ||
    ['current', 'edited'].includes(upload.page) ||
    (hasPage(upload) && !signedIn)
  return (
    <SaveButton
      id={meeting.id}
      sharing={sharing}
      variant={isMain ? 'default' : 'outline'}
      label={pageLabel(upload, sharing.access)}
      needsSignIn={!signedIn && !mustChoose && !isThere}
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
  onPageSaved,
  onMinutesSaved,
}: {
  meeting: Meeting
  upload: Upload | null
  document: (() => string) | undefined
  detail: Detail | undefined
  sharing: ReturnType<typeof useSharing>
  onPageSaved: () => void
  onMinutesSaved: () => void
}) {
  if (upload)
    return (
      <SavePageButton
        meeting={meeting}
        upload={upload}
        sharing={sharing}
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
  isReady,
  review: { title, segments, notes, document },
  id,
  onRedone,
}: {
  tab: Tab
  isReady: boolean
  review: ReturnType<typeof useReview>
  id: number
  onRedone: () => Promise<void>
}) {
  if (tab === 'minutes' && document)
    return <CopyButton icon label="議事録をコピー" text={document} />
  if (tab !== 'transcript' || !isReady) return null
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
  written,
}: {
  sharing: ReturnType<typeof useSharing>
  upload: Upload | null
  written: boolean
}) {
  return (
    <div className="flex shrink-0 flex-col gap-2 px-3 not-empty:py-3">
      <SharingNotice sharing={sharing} />
      {written && upload?.on && upload.page === 'edited' && <EditedNotice />}
    </div>
  )
}
