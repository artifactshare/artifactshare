import { Button } from '@artifactshare/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import { Field, FieldError, FieldLabel } from '@artifactshare/ui/field'
import { IconButton } from '@artifactshare/ui/icon-button'
import { Input } from '@artifactshare/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import { cn } from '@artifactshare/ui/utils'
import { PencilSimpleIcon } from '@phosphor-icons/react'
import { type RefObject, useRef, useState } from 'react'

import {
  type Company,
  type Meeting,
  type Notes,
  type Series,
  createSeries,
  joinSeries,
  loadSeries,
  renameSeries,
} from './api'
import {
  type Access,
  byCompany,
  companyLabel,
  isUndecided,
  sameCompany,
  seriesFor,
} from './companies'
import { startedAt, titleOf } from './format'
import { useLoad } from './hooks'
import { ErrorNote, Facts, Hint } from './parts'

const NONE = 'none'
const NEW = 'new'
const ONE_LINE =
  '*:data-[slot=select-value]:block *:data-[slot=select-value]:truncate'
const IN_WINDOW = 'max-w-[calc(100vw-2rem)]'

type Asked = 'new' | 'name'

function useSeries(meeting: Meeting, access: Access) {
  const [all, setAll] = useState<Series[]>()
  const [version, setVersion] = useState(0)
  useLoad(
    `${meeting.id} ${access.own?.id} ${version}`,
    loadSeries,
    setAll,
    (e) => {
      console.error(e)
      setAll((known) => known ?? [])
    },
  )
  return { all, reload: () => setVersion((last) => last + 1) }
}

function useChoice(join: (series: number | null) => Promise<void>) {
  const [choosing, setChoosing] = useState<string>()
  const [failed, setFailed] = useState(false)
  const choose = async (value: string) => {
    if (choosing) return
    setFailed(false)
    setChoosing(value)
    try {
      await join(value === NONE ? null : Number(value))
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
    setChoosing(undefined)
  }
  return { choosing, failed, choose }
}

const isHidden = (
  offered: Series[],
  access: Access,
  onScreen: 'shared' | undefined,
) =>
  (access.mustChoose && offered.length === 0) ||
  (onScreen === 'shared' && isUndecided(access))

export function SeriesField({
  meeting,
  meetings,
  access,
  notes,
  onScreen,
  beforeChange,
  onChanged,
}: {
  meeting: Meeting
  meetings: Meeting[]
  access: Access
  notes: Notes | undefined
  onScreen?: 'shared'
  beforeChange: () => Promise<void>
  onChanged: () => Promise<void>
}) {
  const { all, reload } = useSeries(meeting, access)
  const apply = async (change: () => Promise<void>) => {
    await beforeChange()
    await change()
    await onChanged()
    reload()
  }
  const { choosing, failed, choose } = useChoice((series) =>
    apply(() => joinSeries(meeting.id, series)),
  )
  const [asked, setAsked] = useState<Asked>()
  const trigger = useRef<HTMLButtonElement>(null)
  const pencil = useRef<HTMLButtonElement>(null)
  const toAsk = useRef<Asked>(undefined)

  const offered = seriesFor(all ?? [], access)
  if (!notes || !all || isHidden(offered, access, onScreen)) return null

  const own = offered.find(({ id }) => id === notes.series)
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <Field orientation="horizontal" className="w-auto min-w-0">
          <FieldLabel
            htmlFor="series"
            className="text-muted-foreground flex-none! shrink-0 whitespace-nowrap"
          >
            定例
          </FieldLabel>
          <SeriesSelect
            value={choosing ?? String(own?.id ?? NONE)}
            offered={offered}
            access={access}
            trigger={trigger}
            describedBy={own && 'series-hint'}
            onChoose={(value) => {
              if (value === NEW) toAsk.current = 'new'
              else void choose(value)
            }}
            onClosed={() => {
              setAsked(toAsk.current)
              toAsk.current = undefined
            }}
          />
        </Field>
        {own && (
          <Hint label="定例の名前を変更">
            <IconButton
              ref={pencil}
              icon={PencilSimpleIcon}
              size="md"
              aria-label="定例の名前を変更"
              onClick={() => setAsked('name')}
            />
          </Hint>
        )}
      </div>
      {own && <SeriesHint notes={notes} company={access.own} />}
      {failed && (
        <ErrorNote>定例を選べませんでした。もう一度お試しください</ErrorNote>
      )}
      {asked && (
        <AskedDialog
          asked={asked}
          own={own}
          meeting={meeting}
          title={own ? '' : notes.title}
          taken={takenNames(offered, asked === 'name' ? own : undefined)}
          earlier={sameCompany(meetings, access)}
          apply={apply}
          reload={reload}
          onClose={() => setAsked(undefined)}
          focusAfter={() =>
            (asked === 'new' ? trigger : pencil).current?.focus()
          }
        />
      )}
    </div>
  )
}

function SeriesHint({
  notes: { follows, company_of_series },
  company,
}: {
  notes: Notes
  company: Company | null
}) {
  return (
    <Facts id="series-hint">
      {follows
        ? `${startedAt(follows)} の会議の続きです`
        : 'この定例の最初の会議です'}
      {company_of_series && company && `。会社も ${company.name} にしました`}
    </Facts>
  )
}

function takenNames(offered: Series[], own: Series | undefined) {
  return offered.filter((series) => series !== own).map(({ name }) => name)
}

function SeriesSelect({
  value,
  offered,
  access: { known, mustChoose },
  trigger,
  describedBy,
  onChoose,
  onClosed,
}: {
  value: string
  offered: Series[]
  access: Access
  trigger: RefObject<HTMLButtonElement | null>
  describedBy: string | undefined
  onChoose: (value: string) => void
  onClosed: () => void
}) {
  const groups = byCompany(offered)
  return (
    <Select value={value} onValueChange={onChoose}>
      <SelectTrigger
        ref={trigger}
        id="series"
        className={cn('max-w-full min-w-0', ONE_LINE)}
        aria-describedby={describedBy}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="start"
        className={IN_WINDOW}
        onCloseAutoFocus={onClosed}
      >
        <SelectGroup>
          <SelectItem value={NONE}>なし</SelectItem>
        </SelectGroup>
        {groups.map(({ company, series }) => (
          <SelectGroup key={company?.id ?? NONE}>
            {groups.length > 1 && company && (
              <SelectLabel>{companyLabel(company, known)}</SelectLabel>
            )}
            {series.map(({ id, name }) => (
              <SelectItem key={id} value={String(id)}>
                {name}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
        {!mustChoose && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectItem value={NEW}>新しい定例を作成</SelectItem>
            </SelectGroup>
          </>
        )}
      </SelectContent>
    </Select>
  )
}

function AskedDialog({
  asked,
  own,
  meeting,
  title,
  taken,
  earlier,
  apply,
  reload,
  ...closing
}: {
  asked: Asked
  own: Series | undefined
  meeting: Meeting
  title: string
  taken: string[]
  earlier: Meeting[]
  apply: (change: () => Promise<void>) => Promise<void>
  reload: () => void
  onClose: () => void
  focusAfter: () => void
}) {
  if (asked === 'new')
    return (
      <SeriesDialog
        title="新しい定例を作成"
        details="次の回で同じ定例を選ぶと、終わっていない「やること」と、話した人の名前の候補を引き継ぎます。"
        name={title}
        taken={taken}
        action="作成する"
        earlier={earlier.filter(
          (m) =>
            m.id < meeting.id &&
            m.series === null &&
            m.status.state === 'transcribed',
        )}
        run={(name, before) =>
          apply(() => createSeries(meeting.id, name, before))
        }
        {...closing}
      />
    )
  if (!own) return null
  return (
    <SeriesDialog
      title="定例の名前を変更"
      details="これまでの会議の名前は変わりません。"
      name={own.name}
      taken={taken}
      action="変更する"
      run={async (name) => {
        await renameSeries(own.id, name)
        reload()
      }}
      {...closing}
    />
  )
}

function SeriesDialog({
  title,
  details,
  name: first,
  taken,
  action,
  earlier = [],
  run,
  onClose,
  focusAfter,
}: {
  title: string
  details: string
  name: string
  taken: string[]
  action: string
  earlier?: Meeting[]
  run: (name: string, earlier: number | null) => Promise<void>
  onClose: () => void
  focusAfter: () => void
}) {
  const [name, setName] = useState(first)
  const [before, setBefore] = useState(NONE)
  const [state, setState] = useState<'idle' | 'wrong' | 'busy' | 'failed'>(
    'idle',
  )
  const input = useRef<HTMLInputElement>(null)
  const problem = !name.trim()
    ? '名前を入力してください'
    : taken.includes(name.trim())
      ? '同じ名前の定例があります。別の名前にするか、一覧から選んでください'
      : null
  const submit = async () => {
    if (state === 'busy') return
    if (problem) {
      setState('wrong')
      input.current?.focus()
      return
    }
    setState('busy')
    try {
      await run(name.trim(), Number(before) || null)
      onClose()
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  const isWrong = state === 'wrong' && problem !== null
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && state !== 'busy' && onClose()}
    >
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-md"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          focusAfter()
        }}
      >
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{details}</DialogDescription>
          </DialogHeader>
          <Field data-invalid={isWrong || undefined}>
            <FieldLabel htmlFor="series-name">定例の名前</FieldLabel>
            <Input
              ref={input}
              id="series-name"
              value={name}
              placeholder="例: 開発チームの週次"
              aria-invalid={isWrong || undefined}
              aria-describedby={isWrong ? 'series-name-error' : undefined}
              onChange={(e) => {
                setName(e.target.value)
                if (state === 'wrong') setState('idle')
              }}
            />
            {isWrong && (
              <FieldError id="series-name-error">{problem}</FieldError>
            )}
          </Field>
          {earlier.length > 0 && (
            <Field>
              <FieldLabel htmlFor="series-earlier">
                前回の会議（あれば）
              </FieldLabel>
              <Select value={before} onValueChange={setBefore}>
                <SelectTrigger
                  id="series-earlier"
                  className={cn('w-full min-w-0', ONE_LINE)}
                  aria-describedby="series-earlier-hint"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent
                  position="popper"
                  align="start"
                  className={IN_WINDOW}
                >
                  <SelectItem value={NONE}>なし</SelectItem>
                  {earlier.map((m) => (
                    <SelectItem key={m.id} value={String(m.id)}>
                      {m.title.trim()
                        ? `${startedAt(m.id)} ${titleOf(m)}`
                        : startedAt(m.id)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Facts id="series-earlier-hint">
                選んだ会議も、この定例に入れます
              </Facts>
            </Field>
          )}
          {state === 'failed' && (
            <ErrorNote>保存できませんでした。もう一度お試しください</ErrorNote>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={state === 'busy'}
              onClick={onClose}
            >
              キャンセル
            </Button>
            <Button type="submit" pending={state === 'busy'}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
