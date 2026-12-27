import type { KeyboardEvent } from 'react'

export function submitOnModEnter(
  event: KeyboardEvent<HTMLTextAreaElement | HTMLFormElement>,
) {
  if (
    event.key !== 'Enter' ||
    !(event.metaKey || event.ctrlKey) ||
    event.nativeEvent.isComposing
  )
    return
  event.preventDefault()
  const { currentTarget } = event
  const form =
    currentTarget instanceof HTMLFormElement
      ? currentTarget
      : currentTarget.form
  const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (form && submit && !submit.disabled) form.requestSubmit(submit)
}
