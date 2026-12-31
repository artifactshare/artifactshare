import { Button } from '@artifactshare/ui/button'
import { useState } from 'react'

import { Accounts } from './accounts'
import type { Calendar, Company } from './api'
import { CalendarLink } from './calendar-link'
import { focusPage } from './keep-focus'
import { Facts } from './parts'
import { t } from './i18n/text.ts'

type Offered = 'calendar' | 'account'
const DECLINED = 'declined-offers'

const declinedBefore = (): Offered[] =>
  JSON.parse(localStorage.getItem(DECLINED) ?? '[]')

function firstOffer(
  calendar: Calendar,
  companies: Company[],
): Offered | undefined {
  const declined = declinedBefore()
  if (calendar.state === 'off' && !declined.includes('calendar'))
    return 'calendar'
  if (companies.length === 0 && !declined.includes('account')) return 'account'
}

export function NextOffer({
  calendar,
  companies,
  onCalendar,
  onAccounts,
}: {
  calendar: Calendar
  companies: Company[]
  onCalendar: () => Promise<void>
  onAccounts: () => Promise<void>
}) {
  // agent-allow(comment): stays after the user accepts, to show that it worked. The next one waits for the next visit.
  const [offered, setOffered] = useState(() => firstOffer(calendar, companies))
  if (!offered) return null
  const later = (
    <>
      <Button
        variant="ghost"
        className="text-muted-foreground"
        onClick={() => {
          const declined = [...declinedBefore(), offered]
          localStorage.setItem(DECLINED, JSON.stringify(declined))
          setOffered(undefined)
          focusPage()
        }}
      >
        {t().offer.later}
      </Button>
      <Facts className="self-center">{t().offer.laterHint}</Facts>
    </>
  )
  return offered === 'calendar' ? (
    <CalendarLink calendar={calendar} onChanged={onCalendar} later={later} />
  ) : (
    <Accounts
      companies={companies}
      meetings={[]}
      onChanged={onAccounts}
      later={companies.length === 0 && later}
    />
  )
}
