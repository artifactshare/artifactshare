import type { Company, Meeting } from './api'
import { t } from './i18n/text.ts'

export type Access = {
  own: Company | null
  account: Company | undefined
  known: Company[]
  choices: Company[]
  mustChoose: boolean
  signedIn: boolean
  hasPages: boolean
}

export const ownerOf = (meeting: Meeting): Company | null =>
  meeting.upload?.company ?? null

export const ALL_COMPANIES = 'all'
export const NO_COMPANY = 'none'

export const filterOf = (meeting: Meeting) => ownerOf(meeting)?.id ?? NO_COMPANY

export const isListed = (meeting: Meeting, filter: string): boolean =>
  filter === ALL_COMPANIES || filterOf(meeting) === filter

export function usableFilter(
  wanted: string,
  companies: Company[],
  meetings: Meeting[],
): string {
  const isThere =
    companies.some(({ id }) => id === wanted) ||
    meetings.some((meeting) => filterOf(meeting) === wanted)
  return companies.length > 1 && isThere ? wanted : ALL_COMPANIES
}

export function filterAfterMove(
  filter: string,
  was: Meeting | undefined,
  now: Meeting | undefined,
): string {
  return was && now && filterOf(was) === filter ? filterOf(now) : filter
}

export function knownCompanies(
  meetings: Meeting[],
  signedInTo: Company[],
): Company[] {
  const known = new Map(signedInTo.map((company) => [company.id, company]))
  for (const meeting of meetings) {
    const owner = ownerOf(meeting)
    if (owner && !known.has(owner.id)) known.set(owner.id, owner)
  }
  return [...known.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export function accessOf(
  meeting: Meeting,
  known: Company[],
  signedInTo: Company[],
): Access {
  const own = ownerOf(meeting)
  const account = own ?? (known.length === 1 ? known[0] : undefined)
  return {
    own,
    account,
    known,
    choices: known.filter(
      ({ id }) => id === own?.id || signedInTo.some((other) => other.id === id),
    ),
    mustChoose:
      !own &&
      signedInTo.length > 0 &&
      (known.length > 1 || meeting.upload?.on === true),
    signedIn: account?.signed_in ?? false,
    hasPages: account?.has_pages ?? signedInTo.some((c) => c.has_pages),
  }
}

export function sameCompany(
  meetings: Meeting[],
  { own, known }: Access,
): Meeting[] {
  return meetings.filter((meeting) => {
    const owner = ownerOf(meeting)
    return owner?.id === own?.id || (known.length < 2 && (!owner || !own))
  })
}

export const isUndecided = ({ own, known }: Access) => !own && known.length > 1

export function companyLabel(company: Company, among: Company[]): string {
  const isAlone = among.every(
    ({ id, name }) => id === company.id || name !== company.name,
  )
  return isAlone
    ? company.name
    : t().common.withNote(company.name, company.email)
}
