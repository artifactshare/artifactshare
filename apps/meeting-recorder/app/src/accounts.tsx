import { Button } from '@artifactshare/ui/button'
import { type ReactNode, useRef, useState } from 'react'

import { type Company, type Meeting, deleteMeetings, signOut } from './api'
import { ownerOf } from './companies'
import { Confirm } from './confirm'
import { Done, Heading } from './parts'
import { SharingNotice } from './sharing'
import { isBusy, useSignIn } from './use-sharing'

export function Accounts({
  companies,
  meetings,
  onChanged,
  later,
}: {
  companies: Company[]
  meetings: Meeting[]
  onChanged: () => Promise<void>
  later?: ReactNode
}) {
  const [target, setTarget] = useState<Company | null>(null)
  const [done, setDone] = useState<string>()
  const result = useRef<HTMLDivElement>(null)
  const work = useSignIn()

  const signIn = async (company: Company | null) => {
    setTarget(company)
    setDone(undefined)
    const added = await work.signIn(company)
    if (added) setDone(`${added.email} でログインしました`)
    await onChanged()
    result.current?.focus()
  }
  return (
    <section className="flex flex-col gap-3">
      <div>
        <Heading>Artifact Share のアカウント</Heading>
        <p className="text-muted-foreground mt-3 text-sm text-pretty">
          {companies.length === 0
            ? 'ログインすると、文字起こしと議事録を、自分だけが見られるページに保存できます。会社ごとに別のアカウントを使えます。'
            : '会社ごとに別のアカウントを使えます。2 つ以上あるときは、会議ごとに、どの会社のものかを選びます。'}
        </p>
      </div>
      {companies.length > 0 && (
        <ul className="border-divider border-t">
          {companies.map((company) => (
            <Account
              key={company.id}
              company={company}
              meetings={meetings.filter(
                (meeting) => ownerOf(meeting)?.id === company.id,
              )}
              isBusy={isBusy(work)}
              onSignIn={() => signIn(company)}
              onDone={async (text) => {
                await onChanged()
                setDone(text)
              }}
              focusAfter={() => result.current?.focus()}
            />
          ))}
        </ul>
      )}
      <div
        ref={result}
        tabIndex={-1}
        className="flex flex-col gap-2 outline-none empty:-mt-3"
      >
        <SharingNotice sharing={{ ...work, own: target }} />
        {done && <Done role="status">{done}</Done>}
      </div>
      <div className="flex flex-wrap gap-2 empty:-mt-3">
        {!isBusy(work) && (
          <Button variant="outline" onClick={() => signIn(null)}>
            {companies.length === 0 ? 'ログイン' : '別の会社でログイン'}
          </Button>
        )}
        {!isBusy(work) && later}
      </div>
    </section>
  )
}

function Account({
  company,
  meetings,
  isBusy: isWaiting,
  onSignIn,
  onDone,
  focusAfter,
}: {
  company: Company
  meetings: Meeting[]
  isBusy: boolean
  onSignIn: () => void
  onDone: (text?: string) => Promise<void>
  focusAfter: () => void
}) {
  const { id, name, email, signed_in, outdated } = company
  const unsaved = meetings.filter(
    ({ upload }) => upload?.page !== 'current' && upload?.page !== 'edited',
  ).length
  return (
    <li className="border-divider flex flex-wrap items-center gap-x-4 gap-y-2 border-b py-3 text-sm">
      <div className="min-w-0 flex-1 basis-56">
        <h3 className="truncate font-semibold">{name}</h3>
        {name !== email && (
          <p className="text-muted-foreground truncate text-xs">{email}</p>
        )}
        {!signed_in && (
          <p className="text-muted-foreground mt-0.5 text-xs text-pretty">
            {outdated
              ? 'アプリを更新したため、もう一度ログインが必要です。'
              : 'ログアウトしています。'}
            ログインするまで、新しい変更はこの PC にだけ保存されます
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {signed_in ? (
          <Confirm
            title={`${name} からログアウトしますか？`}
            details={
              <p>
                会議は、この PC にも Artifact Share にも残ります。{email}{' '}
                でログインし直すまで、新しい変更は保存しません。
              </p>
            }
            action="ログアウトする"
            failure="ログアウトできませんでした。ネットワークを確認して、もう一度お試しください"
            run={async () => {
              await signOut(id)
              await onDone(`${name} からログアウトしました`)
            }}
            focusAfter={focusAfter}
          >
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-label={`${name} からログアウト`}
            >
              ログアウト
            </Button>
          </Confirm>
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={onSignIn}
            disabled={isWaiting}
            aria-label={`${name} にログインし直す`}
          >
            ログインし直す
          </Button>
        )}
        {meetings.length > 0 && (
          <Confirm
            title={`${name} の会議を、この PC から削除しますか？`}
            details={
              <>
                <p>
                  会議 {meetings.length}{' '}
                  件の音声、文字起こし、メモ、議事録を削除します。元に戻せません。
                </p>
                {unsaved > 0 && (
                  <p className="text-foreground font-semibold">
                    うち {unsaved} 件は、最新の内容を Artifact Share
                    に保存していません。
                  </p>
                )}
                <p>
                  Artifact Share のページは残ります。ログインもそのままです。
                </p>
              </>
            }
            action="この PC から削除する"
            isDestructive
            failure="一部の会議を削除できませんでした。文字起こしが終わってから、もう一度お試しください"
            run={async () => {
              try {
                await deleteMeetings(id)
              } catch (e) {
                await onDone()
                throw e
              }
              await onDone(`${name} の会議を、この PC から削除しました`)
            }}
            focusAfter={focusAfter}
          >
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-label={`${name} の、この PC の会議を削除`}
            >
              この PC の会議を削除
            </Button>
          </Confirm>
        )}
      </div>
    </li>
  )
}
