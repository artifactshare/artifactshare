import { Button } from '@artifactshare/ui/button'
import { type ReactNode, useRef, useState } from 'react'

import { type Company, type Meeting, deleteMeetings, signOut } from './api'
import { ownerOf } from './companies'
import { Confirm } from './confirm'
import { Done, Heading } from './parts'
import { SharingNotice } from './sharing'
import { isBusy, useSignIn } from './use-sharing'
import { t } from './i18n/text.ts'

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
    if (added) setDone(t().accounts.signedIn(added.email))
    await onChanged()
    result.current?.focus()
  }
  return (
    <section className="flex flex-col gap-3">
      <div>
        <Heading>{t().accounts.title}</Heading>
        <p className="text-muted-foreground mt-3 text-sm text-pretty">
          {companies.length === 0 ? t().accounts.none : t().accounts.some}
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
        {(!done || isBusy(work)) && (
          <SharingNotice sharing={{ ...work, own: target }} />
        )}
        {done && <Done role="status">{done}</Done>}
      </div>
      <div className="flex flex-wrap gap-2 empty:-mt-3">
        {!isBusy(work) && (
          <Button variant="outline" onClick={() => signIn(null)}>
            {companies.length === 0
              ? t().accounts.signIn
              : t().accounts.signInOther}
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
  const text = t().accounts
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
            {t().common.sentences([
              outdated ? text.outdated : text.signedOut,
              text.signedOutHint,
            ])}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {signed_in ? (
          <Confirm
            title={text.signOutTitle(name)}
            details={<p>{text.signOutBody(email)}</p>}
            action={text.signOutAction}
            failure={text.signOutFailed}
            run={async () => {
              await signOut(id)
              await onDone(text.signOutDone(name))
            }}
            focusAfter={focusAfter}
          >
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-label={text.signOutNamed(name)}
            >
              {' '}
              {text.signOut}
            </Button>
          </Confirm>
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={onSignIn}
            disabled={isWaiting}
            aria-label={text.signInAgainNamed(name)}
          >
            {' '}
            {text.signInAgain}
          </Button>
        )}
        {meetings.length > 0 && (
          <Confirm
            title={text.removeTitle(name)}
            details={
              <>
                <p>{text.removeBody(meetings.length)}</p>
                {unsaved > 0 && (
                  <p className="text-foreground font-semibold">
                    {text.removeUnsaved(unsaved)}
                  </p>
                )}
                <p>{text.removeKeeps}</p>
              </>
            }
            action={text.removeAction}
            isDestructive
            failure={text.removeFailed}
            run={async () => {
              try {
                await deleteMeetings(id)
              } catch (e) {
                await onDone()
                throw e
              }
              await onDone(text.removeDone(name))
            }}
            focusAfter={focusAfter}
          >
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-label={text.removeNamed(name)}
            >
              {' '}
              {text.remove}
            </Button>
          </Confirm>
        )}
      </div>
    </li>
  )
}
