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
import { type ReactNode, useState } from 'react'

import {
  type Detail,
  type Meeting,
  type Notes,
  type Recording,
  type Segment,
  type SharedText,
  type Upload,
  deleteMeeting,
  getsEnglish,
  isRecording,
  loadDetail,
  openShared,
  saveShared,
} from './api'
import type { Access } from './companies'
import { CompanyField } from './company-field'
import { Confirm } from './confirm'
import { OpenTodos, useFollowed } from './follow'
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
import { lineAt } from './lanes'
import { PlayerBar, usePlayer } from './player'
import { ConsentButton } from './new-meeting-screen'
import { RecordingDock } from './recording-dock'
import type { Phase } from './minutes-queue'
import { EnglishComing } from './english-coming'
import { RedoTranscript } from './redo-transcript'
import { PreviousField } from './previous-field'
import { ProgressBar, TranscriptComing } from './transcript-coming'
import { QuestionBar, useQuestions } from './question-bar'
import { marked } from './questions'
import { ReviseBar, useRevision } from './revise-bar'
import { ShareField } from './share-field'
import { SaveButton, SharingNotice } from './sharing'
import { MeetingBar } from './sidebar'
import { Transcript, VoiceNames } from './transcript'
import { BackBar } from './back-bar'
import { useSharing } from './use-sharing'
import { TABS, type Tab, useView } from './view'
import { records } from './i18n/records.ts'
import { t } from './i18n/text.ts'

function useReview(meeting: Meeting, meetings: Meeting[], access: Access) {
  const { notes, change, flush, reload, error } = useNotes(meeting.id)
  const followed = useFollowed(meeting.id, notes)
  const [detail, setDetail] = useState<Detail>()
  const [failed, setFailed] = useState(false)
  const { stop, ...work } = useMinutes(meeting, meetings)
  const minutes = {
    ...work,
    stop: async () => {
      change({ minutes_by: null })
      await flush()
      await stop()
    },
  }

  const isReady = meeting.status.state === 'transcribed'
  const readDetail = async () =>
    isReady ? await loadDetail(meeting.id) : undefined
  useLoad(
    `${meeting.id} ${isReady} ${meeting.english === null} ${meeting.has_previous}`,
    readDetail,
    setDetail,
    () => setFailed(true),
  )

  const title = titleOf({
    id: meeting.id,
    title: notes?.title ?? meeting.title,
  })
  const questions = useQuestions(minutes)
  const segments = detail?.segments ?? []
  const voices = voicesIn(segments)

  const written = minutes.view?.minutes ?? undefined
  const document =
    written && (() => minutesMarkdown(meeting, title, marked(written)))
  const source =
    notes && followed && segments.length > 0
      ? () => ({
          transcript: markdown(meeting, title, segments, notes, followed.todos),
          carried: followed.todos,
        })
      : undefined
  const revision = useRevision(meeting.id, minutes, source)
  const hasWords =
    segments.length > 0 || written !== undefined || !!notes?.memo.trim()
  const upload = hasWords || !isReady ? pageUpload(meeting, access) : null
  const beforeStop = async (minutes_by: Notes['minutes_by']) => {
    change({ minutes_by })
    await flush()
  }
  const beforeBelongs = async () => {
    await Promise.all([flush(), minutes.flush()])
  }
  const onBelongs = async () => {
    const [next] = await Promise.all([readDetail(), reload(), minutes.reload()])
    setDetail(next)
  }
  return {
    isReady,
    openTodos: followed?.todos ?? [],
    notes,
    change,
    beforeStop: notes && beforeStop,
    beforeBelongs,
    onBelongs,
    error,
    people: [
      records().me,
      ...voices.map((voice, i) => notes?.speakers[i]?.trim() || voice),
      ...(followed?.speakers ?? []),
    ],
    detail,
    setDetail,
    failed,
    minutes,
    questions,
    revision,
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

const minutesWait = (meeting: Meeting, earlier: Meeting | undefined) => {
  if (getsEnglish(meeting)) return t().write.startsAfterEnglish
  return earlier && t().write.startsAfter(titleOf(earlier))
}

function MinutesToCome({
  meeting,
  earlier,
  phase,
  review: { title, minutes, source, written, segments, notes },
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
        after={phase === 'waiting' ? minutesWait(meeting, earlier) : undefined}
        onStop={minutes.stop}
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
              {t().meeting.showRequest}
            </Button>
            <Button variant="ghost" onClick={asking.giveUp}>
              {t().meeting.stopWaiting}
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

const waitsFor = (recording: Recording | undefined, modelReady: boolean) => {
  if (recording) return 'recording'
  return modelReady ? 'meeting' : 'setup'
}

export function MeetingScreen({
  meeting,
  meetings,
  access,
  pageFails,
  recording,
  micIsSilent,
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
  recording: Recording | undefined
  micIsSilent: boolean
  modelReady: boolean
  hasArrived: boolean
  phase: Phase | undefined
  onOpen: (id: number) => void
  onDeleted: () => void
  onChanged: () => Promise<void>
}) {
  const review = useReview(meeting, meetings, access)
  const {
    isReady,
    notes,
    change,
    detail,
    failed,
    minutes,
    title,
    segments,
    voices,
    written,
    upload,
  } = review
  const isOnAir = recording?.id === meeting.id
  const view = useView()
  const tab = isOnAir ? 'memo' : view.tab
  const sharing = useSharing(meeting.id, access)
  const player = usePlayer(recording ? undefined : detail?.audio)

  const asking = useAsk(meeting, review, access.signedIn, () =>
    view.open('minutes'),
  )
  const dock = (
    <Dock
      meeting={meeting}
      recording={recording}
      micIsSilent={micIsSilent}
      review={review}
      player={player}
      isExplained={tab !== 'memo'}
      onPick={(seconds) => {
        player.seek(seconds)
        if (segments.length > 0) view.visitTranscript()
      }}
      onOpen={onOpen}
      onChanged={onChanged}
    />
  )
  if (asking.request && asking.isShown)
    return (
      <>
        <AskedScreen
          request={asking.request}
          fails={asking.fails}
          onBack={() => asking.setIsShown(false)}
        />
        {recording && dock}
      </>
    )

  const comingIn = (where: 'minutes' | 'transcript') => (
    <TranscriptComing
      meeting={meeting}
      notes={notes}
      after={waitsFor(recording, modelReady)}
      place={where === 'minutes' && written ? 'above-minutes' : where}
      onChange={change}
      onChanged={onChanged}
    />
  )
  const englishComing = (where: 'minutes' | 'transcript') =>
    meeting.english &&
    detail && (
      <EnglishComing
        meeting={meeting}
        english={meeting.english}
        isRecording={recording !== undefined}
        isReadable={segments.some((segment) => !segment.unread)}
        place={where}
        onChanged={onChanged}
      />
    )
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
          isShared={recording !== undefined}
          onOpen={onOpen}
          onCompany={asking.giveUp}
          onChanged={onChanged}
        />
        <Tabs
          value={tab}
          onValueChange={(name) => view.choose(name as Tab)}
          className="mt-6 gap-6"
        >
          {!isOnAir && <TabNames />}
          <LoadErrors transcript={failed} minutes={minutes.failed} />
          <TabsContent value="minutes" className="flex flex-col gap-8">
            {!isReady && comingIn('minutes')}
            <WrittenMinutes
              review={review}
              uploads={access.hasPages && notes?.uploads === true}
              play={recording ? undefined : player.playFrom}
            />
            {englishComing('minutes')}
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
            <NobodySpoke review={review} />
          </TabsContent>
          <TabsContent value="transcript" className="flex flex-col gap-6">
            {englishComing('transcript')}
            <NobodySpoke review={review}>
              <RedoTranscript id={meeting.id} onRedone={onChanged}>
                <Button variant="outline" className="mt-4">
                  {t().meeting.redoAction}
                </Button>
              </RedoTranscript>
            </NobodySpoke>
            {!isReady && comingIn('transcript')}
            <TranscriptTab
              segments={segments}
              voices={voices}
              notes={notes}
              player={player}
              canPlay={!recording}
              onChange={change}
            />
          </TabsContent>
          <TabsContent
            value="memo"
            {...(isOnAir && {
              'aria-label': t().meeting.tabs.memo,
              'aria-labelledby': undefined,
              tabIndex: -1,
            })}
            className="flex flex-col gap-3"
            onFocus={() => view.open('memo')}
            onBlur={() => isOnAir && view.open()}
          >
            <Memo review={review} isOnAir={isOnAir} />
          </TabsContent>
        </Tabs>
      </Page>
      {tab === 'minutes' && (
        <MinutesBars
          review={review}
          play={recording ? undefined : player.playFrom}
        />
      )}
      <BackBar left={view.left} onBack={view.goBack} />
      {dock}
    </>
  )
}

function NobodySpoke({
  review: { written, detail, segments },
  children,
}: {
  review: ReturnType<typeof useReview>
  children?: ReactNode
}) {
  if (written || !detail || segments.length > 0) return null
  return (
    <div>
      <Lead>{t().meeting.noSpeech}</Lead>
      {children}
    </div>
  )
}

function TabNames() {
  return (
    <TabsList>
      {TABS.map((name) => (
        <TabsTrigger key={name} value={name} className="px-3">
          {t().meeting.tabs[name]}
        </TabsTrigger>
      ))}
    </TabsList>
  )
}

function Memo({
  review: { openTodos, notes, change, error },
  isOnAir,
}: {
  review: ReturnType<typeof useReview>
  isOnAir: boolean
}) {
  return (
    <>
      {isOnAir && (
        <>
          <OpenTodos todos={openTodos} />
          <h2 className="mt-3 text-sm font-semibold first:mt-0">
            {t().meeting.tabs.memo}
          </h2>
        </>
      )}
      <MemoField
        notes={notes}
        onChange={(memo) => change({ memo })}
        error={error}
      />
    </>
  )
}

function Dock({
  meeting,
  recording,
  micIsSilent,
  review: { isReady, beforeStop, segments, notes },
  player,
  isExplained,
  onPick,
  onOpen,
  onChanged,
}: {
  meeting: Meeting
  recording: Recording | undefined
  micIsSilent: boolean
  review: ReturnType<typeof useReview>
  player: ReturnType<typeof usePlayer>
  isExplained: boolean
  onPick: (seconds: number) => void
  onOpen: (id: number) => void
  onChanged: () => Promise<void>
}) {
  if (recording)
    return (
      <RecordingDock
        recording={recording}
        micIsSilent={micIsSilent}
        beforeStop={beforeStop}
        onBack={
          recording.id === meeting.id ? undefined : () => onOpen(recording.id)
        }
      />
    )
  if (isReady)
    return (
      <PlayerBar
        player={player}
        length={meeting.seconds ?? 0}
        segments={segments}
        nameOf={namer(segments, notes?.speakers ?? [])}
        onPick={onPick}
      />
    )
  if (meeting.failure && isExplained) return null
  return <ProgressBar meeting={meeting} onChanged={onChanged} />
}

function About({
  meeting,
  meetings,
  access,
  review,
  isShared,
  onOpen,
  onCompany,
  onChanged,
}: {
  meeting: Meeting
  meetings: Meeting[]
  access: Access
  review: ReturnType<typeof useReview>
  isShared: boolean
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
        onChange={(name) => change({ title: name })}
      />
      <Facts className="mt-1">
        {isRecording(meeting)
          ? t().meeting.recordingSince(startedAt(meeting.id))
          : t().common.list([
              startedAt(meeting.id),
              ...(meeting.seconds === null ? [] : [duration(meeting.seconds)]),
            ])}
      </Facts>
      <PreviousField
        meeting={meeting}
        meetings={meetings}
        access={access}
        notes={notes}
        onScreen={isShared ? 'shared' : undefined}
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
        {isRecording(meeting) && (
          <ConsentButton
            size="sm"
            isCompact
            hasPages={access.hasPages && notes?.uploads === true}
          />
        )}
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
        {shared.length > 0
          ? t().meeting.alsoThere(
              shared.map((text) => (
                <button
                  key={text}
                  type="button"
                  className="text-link hover:text-link-hover cursor-pointer underline underline-offset-3"
                  onClick={() => openShared(id, text).catch(console.error)}
                >
                  {t().meeting.tabs[text]}
                </button>
              )),
            )
          : (detail || !isReady) && t().meeting.onlyHere}
      </span>
    </p>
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
      hint={t().meeting.remove}
      title={t().meeting.removeTitle(title)}
      details={
        <>
          <p>{t().meeting.removeBody}</p>
          {detail &&
            (detail.transcript_shared ||
              detail.minutes_shared ||
              hasPage(meeting.upload)) && <p>{t().meeting.removeKeeps}</p>}
        </>
      }
      action={t().meeting.removeAction}
      isDestructive
      failure={t().meeting.removeFailed}
      run={async () => {
        await deleteMeeting(meeting.id)
        onDeleted()
      }}
    >
      <IconButton icon={TrashIcon} size="md" aria-label={t().meeting.remove} />
    </Confirm>
  )
}

function WrittenMinutes({
  review: { minutes, questions, revision, written, people, source, isReady },
  uploads,
  play,
}: {
  review: ReturnType<typeof useReview>
  uploads: boolean
  play: ((seconds: number) => void) | undefined
}) {
  if (!written) return null
  return (
    <>
      {minutes.unsaved && <ErrorNote>{t().meeting.saveFailed}</ErrorNote>}
      <MinutesEditor
        minutes={written}
        people={people}
        marks={{ ...questions, changed: revision.marks }}
        locked={minutes.isLocked}
        onChange={minutes.change}
        onPlay={isReady ? play : undefined}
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

function MinutesBars({
  review: { questions, revision, minutes, written, segments, notes, isReady },
  play,
}: {
  review: ReturnType<typeof useReview>
  play: ((seconds: number) => void) | undefined
}) {
  return (
    <>
      <QuestionBar
        questions={questions}
        segments={segments}
        nameOf={namer(segments, notes?.speakers ?? [])}
        onPlay={isReady ? play : undefined}
        onWords={revision.want}
      />
      {written && !questions.current && (
        <ReviseBar revision={revision} minutes={minutes} />
      )}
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
      {transcript && <ErrorNote>{t().meeting.transcriptUnreadable}</ErrorNote>}
      {minutes && <ErrorNote>{t().meeting.minutesUnreadable}</ErrorNote>}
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
      label={isShared ? t().save.open : t().save.toArtifactShare}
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
  canPlay,
  onChange,
}: {
  segments: Segment[]
  voices: string[]
  notes: Notes | undefined
  player: ReturnType<typeof usePlayer>
  canPlay: boolean
  onChange: (part: Pick<Notes, 'speakers'>) => void
}) {
  const playing = lineAt(player.time, segments)
  return (
    <div>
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
        jumps={player.jumps}
        onPlay={canPlay ? player.playFrom : undefined}
      />
    </div>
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
    return <CopyButton icon label={t().meeting.copyMinutes} text={document} />
  if (tab !== 'transcript' || !isReady) return null
  return (
    <>
      <RedoTranscript id={id} hint={t().meeting.redoAction} onRedone={onRedone}>
        <Button
          ref={keepFocus}
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
        >
          <ArrowClockwiseIcon aria-hidden="true" />
          <span className="max-tablet:sr-only">{t().meeting.redoAction}</span>
        </Button>
      </RedoTranscript>
      <CopyButton
        icon
        label={t().meeting.copyTranscript}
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
