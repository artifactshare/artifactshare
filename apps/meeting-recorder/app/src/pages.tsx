import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from '@artifactshare/ui/field'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from '@artifactshare/ui/popover'
import {
  CaretDownIcon,
  CheckCircleIcon,
  CloudIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import type { ReactNode } from 'react'

import { type Meeting, type Notes, type Upload, chooseCompany } from './api'
import type { Access } from './companies'
import { type Progress, accountNote, hasPage, pageState } from './page-sync'

export function UploadField({
  meeting,
  access: { own, choices, account },
  notes,
  onChange,
}: {
  meeting: Meeting
  access: Access
  notes: Notes | undefined
  onChange: (part: Pick<Notes, 'uploads'>) => void
}) {
  if (!notes) return null
  const { id, upload } = meeting
  const turn = async (uploads: boolean) => {
    const [only] = choices
    if (uploads && !own && only && choices.length === 1)
      await chooseCompany(id, only.id).catch(console.error)
    onChange({ uploads })
  }
  return (
    <Field orientation="horizontal">
      <Checkbox
        id="upload"
        checked={notes.uploads}
        onCheckedChange={(uploads) => void turn(uploads === true)}
      />
      <FieldContent>
        <FieldLabel htmlFor="upload">
          この会議を {account ? `${account.name} の ` : ''}Artifact Share
          に自動で保存する
        </FieldLabel>
        <FieldDescription className="text-pretty">
          {!notes.uploads && hasPage(upload)
            ? '保存したページは残っています。不要なときは、Artifact Share で削除してください'
            : '文字起こし、メモ、議事録を保存します。共有するまで、見られるのは自分だけです。音声は送りません'}
        </FieldDescription>
      </FieldContent>
    </Field>
  )
}

export function EditedNotice() {
  return (
    <NoticeBanner kind="warning">
      <p className="font-semibold">
        アプリでの変更は、Artifact Share に送っていません
      </p>
      <p>
        Artifact Share でも議事録が直されていたので、Artifact Share
        の内容を残しました。アプリの内容を使うときは、右上の「議事録をコピー」を押して、Artifact
        Share に貼り付けてください
      </p>
    </NoticeBanner>
  )
}

const PAGE_MARKS = {
  warning: { Icon: WarningCircleIcon, className: 'text-warning' },
  saved: { Icon: CheckCircleIcon, className: 'text-success' },
  idle: { Icon: CloudIcon, className: undefined },
}

function pageTone(
  upload: Upload,
  fails: boolean,
  { signedIn, mustChoose }: Access,
): keyof typeof PAGE_MARKS {
  if (!upload.on) return 'idle'
  if (upload.page === 'current') return 'saved'
  if (upload.page === 'gone') return 'warning'
  if (upload.page === 'edited') return 'idle'
  return fails || !signedIn || mustChoose ? 'warning' : 'idle'
}

export function PageState({
  upload,
  fails,
  access,
  transcript,
  onSave,
  children,
}: {
  upload: Upload
  fails: boolean
  transcript: Progress
  access: Access
  onSave: () => void
  children: ReactNode
}) {
  const tone = pageTone(upload, fails, access)
  const { Icon, className } = PAGE_MARKS[tone]
  const state = pageState(upload, fails, access, transcript)
  const note = accountNote(upload) ?? (tone === 'warning' ? state : null)
  return (
    <Popover>
      <span role="status" className="sr-only">
        {state}
      </span>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground min-w-0 shrink"
        >
          <Icon className={className} aria-hidden="true" />
          <span className="truncate">{state}</span>
          <CaretDownIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex w-80 flex-col gap-3"
        aria-label="Artifact Share への保存"
      >
        {note && <p className="text-sm text-pretty">{note}</p>}
        {upload.on && upload.page === 'old' && !access.signedIn && (
          <PopoverClose asChild>
            <Button size="sm" className="self-start" onClick={onSave}>
              ログインして保存
            </Button>
          </PopoverClose>
        )}
        {children}
      </PopoverContent>
    </Popover>
  )
}
