import type { Company, Meeting, Series } from './api'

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

export function seriesFor(all: Series[], { own, known }: Access): Series[] {
  if (!own) return all
  return all.filter(({ company }) =>
    company ? company.id === own.id : known.length < 2,
  )
}

export const isUndecided = ({ own, known }: Access) => !own && known.length > 1

export function byCompany(all: Series[]) {
  const groups = new Map<
    string | undefined,
    { company: Company | null; series: Series[] }
  >()
  for (const series of all) {
    const { company } = series
    const group = groups.get(company?.id) ?? { company, series: [] }
    group.series.push(series)
    groups.set(company?.id, group)
  }
  return [...groups.values()]
}

export function companyLabel(company: Company, among: Company[]): string {
  const isAlone = among.every(
    ({ id, name }) => id === company.id || name !== company.name,
  )
  return isAlone ? company.name : `${company.name}（${company.email}）`
}
