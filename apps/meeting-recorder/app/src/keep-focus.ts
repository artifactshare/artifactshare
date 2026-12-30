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

export function bringIntoView(selector: string, at = 0) {
  const isCalm = matchMedia('(prefers-reduced-motion: reduce)').matches
  document.querySelectorAll(selector)[at]?.scrollIntoView({
    block: 'center',
    behavior: isCalm ? 'auto' : 'smooth',
  })
}
