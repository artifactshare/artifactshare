export function isFormSubmission(request: Request) {
  const type = request.headers.get('Content-Type') ?? ''
  return (
    type.startsWith('application/x-www-form-urlencoded') ||
    type.startsWith('multipart/form-data')
  )
}

export function stringValue(value: FormDataEntryValue | null): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}
