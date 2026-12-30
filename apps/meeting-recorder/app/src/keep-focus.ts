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
