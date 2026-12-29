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

import type { Notes, Upload } from './api'
import { accountNote, hasPage, pageState } from './page-sync'

export function UploadField({
  upload,
  notes,
  onChange,
}: {
  upload: Upload | null
  notes: Notes | undefined
  onChange: (part: Pick<Notes, 'uploads'>) => void
}) {
  if (!notes) return null
  return (
    <Field orientation="horizontal">
      <Checkbox
        id="upload"
        checked={notes.uploads}
        onCheckedChange={(uploads) => onChange({ uploads: uploads === true })}
      />
      <FieldContent>
        <FieldLabel htmlFor="upload">
          この会議を Artifact Share に自動で保存する
        </FieldLabel>
        <FieldDescription className="text-pretty">
          {!notes.uploads && hasPage(upload)
            ? '保存したページは残っています。消すには、Artifact Share で削除してください'
            : '文字起こし、メモ、議事録を保存します。共有するまで、見られるのは自分だけです。音声は保存しません'}
        </FieldDescription>
      </FieldContent>
    </Field>
  )
}

export function EditedNotice() {
  return (
    <NoticeBanner kind="warning">
      <p className="font-semibold">アプリでの変更は、サイトに送っていません</p>
      <p>
        議事録がサイトでも直されていたので、サイトの内容を残しました。アプリの内容を使うときは、右上の「議事録をコピー」で写し、サイトで貼り付けてください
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
  signedIn: boolean,
): keyof typeof PAGE_MARKS {
  if (!upload.on) return 'idle'
  if (upload.page === 'current') return 'saved'
  if (upload.page === 'gone') return 'warning'
  if (upload.page === 'edited') return 'idle'
  return fails || !signedIn ? 'warning' : 'idle'
}

export function PageState({
  upload,
  fails,
  signedIn,
  onSave,
  children,
}: {
  upload: Upload
  fails: boolean
  signedIn: boolean
  onSave: () => void
  children: ReactNode
}) {
  const tone = pageTone(upload, fails, signedIn)
  const { Icon, className } = PAGE_MARKS[tone]
  const state = pageState(upload, fails, signedIn)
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
        {upload.on && upload.page === 'old' && !signedIn && (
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
