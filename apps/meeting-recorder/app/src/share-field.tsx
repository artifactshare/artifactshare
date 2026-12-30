import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { Field, FieldLabel } from '@artifactshare/ui/field'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import { CircleNotchIcon } from '@phosphor-icons/react'
import { type ReactNode, useRef, useState } from 'react'

import {
  type Destination,
  type Meeting,
  type Moved,
  type Places,
  chooseProjects,
  loadPlaces,
  openShared,
  shareWith,
} from './api'
import { focusOnce, useOnReturn } from './hooks'
import { updatePage } from './page-sync'
import { ErrorNote } from './parts'

const MORE = 'more'

const PROBLEMS = {
  'not-allowed':
    'このプロジェクトには、今は共有できません。ほかの共有先を選ぶか、「共有先を追加」からもう一度追加してください',
  gone: 'ページが見つかりません。もう一度保存すると、共有できます',
  share: '共有できませんでした。ネットワークを確認して、もう一度お試しください',
  'take-back':
    '共有を取り消せませんでした。ネットワークを確認して、もう一度お試しください',
  browser: 'ブラウザを開けませんでした。もう一度お試しください',
}
type Problem = keyof typeof PROBLEMS | 'elsewhere'
type Work = 'share' | 'take-back'

const isShared = ({ place }: Places) =>
  place !== null && place.visibility !== 'private'

function usePlaces(id: number, follows: number | null) {
  const [places, setPlaces] = useState<Places & { follows: number | null }>()
  const [failed, setFailed] = useState(false)
  const [chosen, setChosen] = useState<string>()
  const [hasAdded, setHasAdded] = useState(false)
  const latest = useRef(0)
  const isAdding = useRef(false)

  const load = async () => {
    const mine = ++latest.current
    try {
      const next = await loadPlaces(id)
      if (latest.current !== mine) return
      if (isAdding.current && places) {
        const known = new Set(places.destinations.map((d) => d.project_id))
        const added = next.destinations.filter((d) => !known.has(d.project_id))
        if (added.length > 0) {
          isAdding.current = false
          setHasAdded(true)
        }
        if (added.length === 1) setChosen(added[0]?.project_id)
      }
      setPlaces({ ...next, follows })
      setFailed(false)
      return next
    } catch (e) {
      console.error(e)
      if (latest.current === mine) setFailed(true)
    }
  }
  useOnReturn(`${id} ${follows}`, load)

  const usual = places?.follows === follows ? places.usual : null
  const wanted = chosen ?? usual
  return {
    places,
    failed,
    hasAdded,
    load,
    forget: () => setPlaces(undefined),
    choose: setChosen,
    target: places?.destinations.find(
      (d) => d.project_id === wanted && d.can_post,
    ),
    add: async () => {
      isAdding.current = true
      await chooseProjects(id)
    },
  }
}

function useMove(
  meeting: Meeting,
  { load, forget }: Pick<ReturnType<typeof usePlaces>, 'load' | 'forget'>,
  beforeShare: () => Promise<void>,
) {
  const [work, setWork] = useState<Work>()
  const [problem, setProblem] = useState<Problem>()
  const [isMoved, setIsMoved] = useState(false)

  const move = async (next: Work, run: () => Promise<Moved>) => {
    if (work) return
    setWork(next)
    setProblem(undefined)
    const moved = await run().catch((e: unknown) => {
      console.error(e)
    })
    // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- reads where the page is after the move
    const places = await load()
    if (!places) forget()
    else if (isShared(places) === (next === 'share')) setIsMoved(true)
    else setProblem(moved === 'done' ? 'elsewhere' : (moved ?? next))
    setWork(undefined)
  }
  return {
    work,
    problem,
    setProblem,
    isMoved,
    share: (project: string, notify: boolean) =>
      move('share', async () => {
        await beforeShare()
        if (meeting.upload?.on) await updatePage(meeting, false)
        return shareWith(meeting.id, project, notify)
      }),
    takeBack: () => move('take-back', () => shareWith(meeting.id, null, false)),
  }
}

export function ShareField({
  meeting,
  follows,
  hasMinutes,
  beforeShare,
}: {
  meeting: Meeting
  follows: number | null
  hasMinutes: boolean
  beforeShare: () => Promise<void>
}) {
  const known = usePlaces(meeting.id, follows)
  const { places, failed, hasAdded, load, target, choose, add } = known
  const move = useMove(meeting, known, beforeShare)
  const what = hasMinutes ? '議事録、文字起こし、メモ' : '文字起こしとメモ'
  const isSynced = meeting.upload?.on === true
  const addProject = () =>
    add().catch((e: unknown) => {
      console.error(e)
      move.setProblem('browser')
    })
  return (
    <section aria-label="共有" className="mt-3 flex flex-col gap-1.5">
      {!places ? (
        <Loading failed={failed} onRetry={load} />
      ) : isShared(places) ? (
        <SharedWith
          id={meeting.id}
          places={places}
          what={what}
          isSynced={isSynced}
          isBusy={move.work !== undefined}
          takesFocus={move.isMoved}
          onTakeBack={move.takeBack}
        />
      ) : move.problem === 'elsewhere' ? (
        <Elsewhere id={meeting.id}>
          Artifact Share で共有先が変わったので、アプリからは変更できません
        </Elsewhere>
      ) : places.destinations.length === 0 ? (
        <NoProjects onAdd={addProject} />
      ) : (
        <ShareForm
          destinations={places.destinations}
          target={target}
          what={what}
          isSynced={isSynced}
          isBusy={move.work !== undefined}
          takesFocus={move.isMoved || hasAdded}
          onChoose={(project) => {
            move.setProblem(undefined)
            choose(project)
          }}
          onAdd={addProject}
          onShare={move.share}
        />
      )}
      {move.problem && move.problem !== 'elsewhere' && (
        <ErrorNote>{PROBLEMS[move.problem]}</ErrorNote>
      )}
    </section>
  )
}

function Row({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
  )
}

function Effect({ busy, children }: { busy?: string; children: ReactNode }) {
  return (
    <p
      id="share-hint"
      role="status"
      className="text-muted-foreground text-sm text-pretty"
    >
      {busy ? (
        <span className="flex items-center gap-1.5">
          <CircleNotchIcon
            className="shrink-0 motion-safe:animate-spin"
            aria-hidden="true"
          />
          {busy}
        </span>
      ) : (
        children
      )}
    </p>
  )
}

function Elsewhere({ id, children }: { id: number; children: ReactNode }) {
  return (
    <Row>
      <p role="status" className="text-sm">
        {children}
      </p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => openShared(id, 'minutes').catch(console.error)}
      >
        ページを開いて確認
      </Button>
    </Row>
  )
}

function Label({ children }: { children: ReactNode }) {
  return (
    <span className="text-muted-foreground shrink-0 text-sm">{children}</span>
  )
}

function Loading({
  failed,
  onRetry,
}: {
  failed: boolean
  onRetry: () => Promise<unknown>
}) {
  const [isBusy, setIsBusy] = useState(false)
  const retry = async () => {
    setIsBusy(true)
    await onRetry().finally(() => setIsBusy(false))
  }
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-2">
      <p role="status" className="text-muted-foreground text-sm">
        {failed && !isBusy
          ? '今の共有先を確認できませんでした'
          : '共有先を確認しています'}
      </p>
      {failed && (
        <Button
          variant="outline"
          size="sm"
          pending={isBusy}
          onClick={() => void retry()}
        >
          もう一度確認
        </Button>
      )}
    </div>
  )
}

function NoProjects({ onAdd }: { onAdd: () => unknown }) {
  return (
    <>
      <Row>
        <Label>共有先</Label>
        <Button
          variant="outline"
          aria-describedby="share-hint"
          onClick={() => void onAdd()}
        >
          共有先を追加
        </Button>
      </Row>
      <Effect>
        見られるのは自分だけです。このアプリから共有できるプロジェクトを、ブラウザで追加します。プロジェクトごとに
        1 回だけです
      </Effect>
    </>
  )
}

function Readers({
  project: { base_visibility, has_guests },
}: {
  project: Destination
}) {
  return (
    <span className="text-foreground font-medium">
      {base_visibility === 'workspace' ? '社内全員' : 'プロジェクトのメンバー'}
      {has_guests && 'と、招待された社外の人'}
    </span>
  )
}

function ShareForm({
  destinations,
  target,
  what,
  isSynced,
  isBusy,
  takesFocus,
  onChoose,
  onAdd,
  onShare,
}: {
  destinations: Destination[]
  target: Destination | undefined
  what: string
  isSynced: boolean
  isBusy: boolean
  takesFocus: boolean
  onChoose: (project: string) => void
  onAdd: () => unknown
  onShare: (project: string, notify: boolean) => unknown
}) {
  const [quiet, setQuiet] = useState<string>()
  return (
    <>
      <Row>
        <Field orientation="horizontal" className="w-auto min-w-0">
          <FieldLabel
            htmlFor="share-with"
            className="text-muted-foreground flex-none! shrink-0 whitespace-nowrap"
          >
            共有先
          </FieldLabel>
          <Select
            value={target?.project_id ?? ''}
            disabled={isBusy}
            onValueChange={(value) =>
              value === MORE ? void onAdd() : onChoose(value)
            }
          >
            <SelectTrigger
              ref={takesFocus ? focusOnce : undefined}
              id="share-with"
              className="max-w-full min-w-0 *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate"
              aria-describedby="share-hint"
            >
              <SelectValue placeholder="選んでください" />
            </SelectTrigger>
            <SelectContent
              position="popper"
              align="start"
              className="max-w-[calc(100vw-2rem)]"
            >
              <SelectGroup>
                {destinations.map(({ project_id, name, can_post }) => (
                  <SelectItem
                    key={project_id}
                    value={project_id}
                    disabled={!can_post}
                  >
                    {name}
                    {!can_post && '（投稿する権限がありません）'}
                  </SelectItem>
                ))}
              </SelectGroup>
              <SelectSeparator />
              <SelectGroup>
                <SelectItem value={MORE}>
                  共有先を追加（ブラウザで開く）
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </Row>
      <Effect busy={isBusy ? '共有しています' : undefined}>
        {target ? (
          <>
            まだ共有していません。共有すると、
            <Readers project={target} />
            が、{what}を見られます
            {isSynced && '。あとで直した内容も、自動で反映されます'}
          </>
        ) : (
          '今見られるのは自分だけです'
        )}
      </Effect>
      {target && (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          {target.slack_channel && (
            <Field orientation="horizontal" className="w-auto min-w-0">
              <Checkbox
                id="share-notify"
                checked={quiet !== target.project_id}
                disabled={isBusy}
                onCheckedChange={(on) =>
                  setQuiet(on === true ? undefined : target.project_id)
                }
              />
              <FieldLabel htmlFor="share-notify" className="min-h-6">
                Slack の #{target.slack_channel} に知らせる
              </FieldLabel>
            </Field>
          )}
          <Button
            variant="outline"
            className="max-w-full min-w-0"
            pending={isBusy}
            aria-describedby="share-hint"
            onClick={() =>
              void onShare(target.project_id, quiet !== target.project_id)
            }
          >
            <span className="truncate">{target.name}</span>
            <span className="-ml-1 shrink-0 whitespace-pre"> に共有</span>
          </Button>
        </div>
      )}
    </>
  )
}

function SharedWith({
  id,
  places: { place, destinations },
  what,
  isSynced,
  isBusy,
  takesFocus,
  onTakeBack,
}: {
  id: number
  places: Places
  what: string
  isSynced: boolean
  isBusy: boolean
  takesFocus: boolean
  onTakeBack: () => unknown
}) {
  const project =
    place?.visibility === 'project'
      ? destinations.find((d) => d.project_id === place.project_id)
      : undefined
  if (!project)
    return <Elsewhere id={id}>Artifact Share で共有しています</Elsewhere>
  return (
    <>
      <Row>
        <Label>共有先</Label>
        <p
          ref={takesFocus ? focusOnce : undefined}
          tabIndex={-1}
          className="min-w-0 text-sm break-words outline-none"
        >
          {project.name}
          <span className="text-muted-foreground"> に共有しています</span>
        </p>
        <Button
          variant="outline"
          size="sm"
          pending={isBusy}
          aria-describedby="share-hint"
          onClick={() => void onTakeBack()}
        >
          共有を取り消す
        </Button>
      </Row>
      <Effect busy={isBusy ? '取り消しています' : undefined}>
        <Readers project={project} />
        が、{what}を見られます
        {isSynced && '。直した内容も、自動で反映されます'}
        。取り消すと、見られるのは自分だけに戻ります。すでに読まれた内容と、Slack
        に知らせた投稿は残ります
      </Effect>
    </>
  )
}
