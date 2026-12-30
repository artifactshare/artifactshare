import { useRef, useState } from 'react'

import {
  type Meeting,
  type Upload,
  loadDetail,
  loadMinutes,
  loadPageStamp,
  lookForPage,
  savePage,
} from './api'
import type { Access } from './companies'
import { minutesMarkdown, namer, pageOf, titleOf } from './format'
import { useOnReturn } from './hooks'
import { marked } from './questions'

const QUIET_MS = 10_000
const RETRY_MS = 30_000
const MAX_RETRY_MS = 30 * 60_000

export async function updatePage(
  meeting: Meeting,
  again: boolean,
): Promise<boolean> {
  const stamp = await loadPageStamp(meeting.id)
  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- the stamp is read first, so that a change during the upload leads to another one
  const [{ notes, segments }, { minutes }] = await Promise.all([
    loadDetail(meeting.id),
    loadMinutes(meeting.id),
  ])
  if (segments.length === 0 && !minutes && !notes.memo.trim()) return false
  const nameOf = namer(segments, notes.speakers)
  const title = titleOf({ id: meeting.id, title: notes.title })
  await savePage({
    id: meeting.id,
    markdown: minutes
      ? minutesMarkdown(meeting, title, marked(minutes))
      : pageOf(meeting, title),
    meeting: {
      started_at: new Date(meeting.id).toISOString(),
      seconds: Math.round(meeting.seconds ?? 0),
      transcript: segments.map((s) => ({
        start: s.start,
        speaker: nameOf(s).slice(0, 80),
        text: s.text,
      })),
      notes: notes.memo,
      app_data: { version: 1, follows: notes.follows, minutes },
    },
    stamp,
    again,
  })
  return true
}

type Try = { stamp: string; at: number; wait: number }

const tryStamp = ({ company, stamp }: Upload) => `${company?.id} ${stamp}`

export function usePages() {
  const [failing, setFailing] = useState<ReadonlySet<number>>(new Set())
  const tries = useRef(new Map<number, Try>())
  const busy = useRef(false)

  const isDue = ({ id, status, upload }: Meeting) => {
    if (
      status.state !== 'transcribed' ||
      !upload?.on ||
      !upload.company?.has_pages ||
      !upload.company.signed_in ||
      ['current', 'edited', 'gone'].includes(upload.page)
    )
      return false
    const last = tries.current.get(id)
    if (last?.stamp === tryStamp(upload))
      return Date.now() >= last.at + last.wait
    if (upload.page === 'unsure') return true
    tries.current.set(id, {
      stamp: tryStamp(upload),
      at: Date.now(),
      wait: QUIET_MS,
    })
    return false
  }
  const update = async (meeting: Meeting, stamp: string) => {
    busy.current = true
    const { id } = meeting
    const isKnown = failing.has(id)
    try {
      if (await updatePage(meeting, false)) tries.current.delete(id)
      else tries.current.set(id, { stamp, at: Date.now(), wait: Infinity })
      if (isKnown)
        setFailing((ids) => new Set([...ids].filter((other) => other !== id)))
    } catch (e) {
      console.error(e)
      const last = tries.current.get(id)?.wait ?? 0
      tries.current.set(id, {
        stamp,
        at: Date.now(),
        wait: Math.min(Math.max(last * 2, RETRY_MS), MAX_RETRY_MS),
      })
      if (!isKnown) setFailing((ids) => new Set([...ids, id]))
    } finally {
      busy.current = false
    }
  }

  const updatePages = (meetings: Meeting[]) => {
    if (busy.current) return
    const meeting = meetings.find(isDue)
    if (meeting?.upload) void update(meeting, tryStamp(meeting.upload))
  }

  return { failingPages: failing, updatePages }
}

export function useLookForPage(id: number, isOn: boolean) {
  useOnReturn(isOn ? id : undefined, () => lookForPage(id).catch(console.error))
}

export const hasPage = (upload: Upload | null) =>
  upload !== null && ['old', 'current', 'edited'].includes(upload.page)

export type Progress = 'coming' | 'failed' | 'ready'

export const progressOf = ({ status, failure }: Meeting): Progress =>
  failure ? 'failed' : status.state === 'transcribed' ? 'ready' : 'coming'

export function pageState(
  { on, page, company }: Upload,
  fails: boolean,
  { signedIn, mustChoose }: Access,
  transcript: Progress,
): string {
  if (!on && (page === 'none' || page === 'gone')) return '自動では保存しません'
  if (!on)
    return page === 'unsure'
      ? 'Artifact Share に保存できたか確認できていません'
      : '今後の変更は Artifact Share に保存しません'
  if (page === 'current') return '保存済み'
  if (page === 'edited') return 'Artifact Share で直した議事録を残しています'
  if (page === 'gone') return 'ページが見つかりません。自動では保存しません'
  if (page === 'none' || page === 'unsure') {
    if (mustChoose) return '会社を選ぶと保存します'
    if (!signedIn)
      return company
        ? `ログインが必要です（${company.name}、未保存）`
        : 'ログインすると、自動で保存します'
    if (transcript === 'coming')
      return `${company?.name ?? 'Artifact Share'} に自動で保存します`
    if (transcript === 'failed') return 'まだ保存していません'
    return fails
      ? 'まだ保存できていません。自動でやり直します'
      : page === 'none'
        ? 'まもなく保存します'
        : '保存しています'
  }
  if (!signedIn)
    return company
      ? `ログインが必要です（${company.name}、未保存の変更あり）`
      : '未保存の変更があります。ログインが必要です'
  if (transcript === 'coming') return '変更は文字起こしのあとに保存します'
  if (transcript === 'failed') return '保存していない変更があります'
  return fails
    ? '最新の変更をまだ保存できていません。自動でやり直します'
    : '変更を保存しています'
}

export function accountNote(upload: Upload): string | null {
  if (!upload.company || upload.company.signed_in) return null
  const account = upload.company.email
  return hasPage(upload) && !(upload.on && upload.page === 'old')
    ? `${account} のページです。開けないときは、ブラウザのアカウントを切り替えてください`
    : `この会議は ${account} のものです。このアカウントでログインするまで、保存しません`
}

export function pageLabel(
  upload: Upload,
  { signedIn, mustChoose }: Access,
): string {
  if (hasPage(upload)) return 'Artifact Share で開く'
  if (mustChoose) return 'Artifact Share に保存'
  if (!signedIn) return 'ログインして保存'
  if (upload.page === 'gone') return 'もう一度保存'
  return upload.on ? '今すぐ保存' : 'Artifact Share に保存'
}

export function pageUpload(
  { upload }: Meeting,
  { hasPages }: Access,
): Upload | null {
  const waitsForSignIn =
    upload?.company?.signed_in === false && (upload.on || upload.has_files)
  return hasPages || waitsForSignIn ? upload : null
}
