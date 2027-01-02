const formatters = new Map<string, Intl.DateTimeFormat>()

export function formatAuditTime(iso: string, timeZone: string): string {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('sv-SE', {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone,
    })
    formatters.set(timeZone, formatter)
  }
  return formatter.format(new Date(iso))
}
