import type { KeyboardEvent } from 'react'

export function submitOnModEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (
    event.key !== 'Enter' ||
    !(event.metaKey || event.ctrlKey) ||
    event.nativeEvent.isComposing
  )
    return
  event.preventDefault()
  const form = event.currentTarget.form
  const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (form && submit && !submit.disabled) form.requestSubmit(submit)
}
