import { expect } from 'vitest'
import type { Locator } from 'vitest/browser'

export function lostConnection(): Promise<never> {
  return Promise.reject(new TypeError('Failed to fetch'))
}

export function throughClientAction<Args extends { request: Request }>(
  clientAction: (args: never) => unknown,
  serverAction: (args: Args) => Promise<unknown>,
) {
  return (args: Args) =>
    clientAction({ ...args, serverAction: () => serverAction(args) } as never)
}

export function recordStatusBeside(submit: Locator) {
  const region = submit.element().nextElementSibling
  if (region?.getAttribute('role') !== 'status')
    throw new Error('The submit button has no status region beside it')
  const heard: string[] = []
  new MutationObserver(() => heard.push(region.textContent ?? '')).observe(
    region,
    { childList: true, subtree: true, characterData: true },
  )
  return { heard, region }
}

export async function expectKeptWithProblem({
  field,
  value,
  submit,
  message,
}: {
  field: Locator
  value: string | number
  submit: Locator
  message: string
}) {
  await expect.element(submit).toHaveAccessibleDescription(message)
  await expect.element(submit).toHaveFocus()
  await expect.element(submit).not.toHaveAttribute('aria-disabled')
  if (field.element().getAttribute('role') === 'combobox')
    await expect.element(field).toHaveTextContent(value)
  else await expect.element(field).toHaveValue(value)
  expect(document.querySelector('[data-screen-capture-error]')).toBeNull()
}
