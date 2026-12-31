export function focusPage() {
  const main = document.querySelector('main')
  main?.setAttribute('tabindex', '-1')
  main?.focus()
}

export const keepFocus = () => () => {
  // agent-allow(timer): the browser drops the focus only after the focused button has left the page
  setTimeout(() => {
    if (document.activeElement === document.body) focusPage()
  })
}

export function glideTo(element: Element | undefined) {
  const isCalm = matchMedia('(prefers-reduced-motion: reduce)').matches
  element?.scrollIntoView({
    block: 'center',
    behavior: isCalm ? 'auto' : 'smooth',
  })
}

export const bringIntoView = (selector: string, at = 0) =>
  glideTo(document.querySelectorAll(selector)[at])

export function isInSight(element: Element): boolean {
  const view = element.closest('main')?.getBoundingClientRect()
  if (!view) return false
  const { top, bottom } = element.getBoundingClientRect()
  return top >= view.top && bottom <= view.bottom
}
