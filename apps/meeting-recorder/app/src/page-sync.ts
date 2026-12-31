import { type ReactNode, useRef, useState } from 'react'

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
import { t } from './i18n/text.ts'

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
  const text = t().pages.state
  if (!on && (page === 'none' || page === 'gone')) return text.off
  if (!on) return page === 'unsure' ? text.offUnsure : text.offLater
  if (page === 'current') return text.saved
  if (page === 'edited') return text.edited
  if (page === 'gone') return text.gone
  if (page === 'none' || page === 'unsure') {
    if (mustChoose) return text.chooseCompany
    if (!signedIn)
      return company ? text.signInUnsaved(company.name) : text.signIn
    if (transcript === 'coming')
      return text.willSave(company?.name ?? 'Artifact Share')
    if (transcript === 'failed') return text.notYet
    return fails ? text.retrying : page === 'none' ? text.soon : text.saving
  }
  if (!signedIn)
    return company ? text.changesSignInTo(company.name) : text.changesSignIn
  if (transcript === 'coming') return text.changesAfterTranscript
  if (transcript === 'failed') return text.changesUnsaved
  return fails ? text.changesRetrying : text.changesSaving
}

export function accountNote(upload: Upload): string | null {
  if (!upload.company || upload.company.signed_in) return null
  const account = upload.company.email
  return hasPage(upload) && !(upload.on && upload.page === 'old')
    ? t().pages.ofAccount(account)
    : t().pages.belongsTo(account)
}

export function pageLabel(
  upload: Upload,
  { signedIn, mustChoose }: Access,
): ReactNode {
  const text = t().save
  if (hasPage(upload)) return text.open
  if (mustChoose) return text.toArtifactShare
  if (!signedIn) return text.afterSignIn
  if (upload.page === 'gone') return text.again
  return upload.on ? text.now : text.toArtifactShare
}

export function pageUpload(
  { upload }: Meeting,
  { hasPages }: Access,
): Upload | null {
  const waitsForSignIn =
    upload?.company?.signed_in === false && (upload.on || upload.has_files)
  return hasPages || waitsForSignIn ? upload : null
}
