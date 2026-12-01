import type { ReporterState } from './state.js'

export function cssPath(ctx: ReporterState, element: Element | null) {
  if (!element || element.nodeType !== 1) return null
  let parts = []
  while (element && element.nodeType === 1 && element !== ctx.doc.body) {
    let name = element.nodeName.toLowerCase()
    let index = 1
    let sibling: Element | null = element
    while ((sibling = sibling.previousElementSibling)) {
      if (sibling.nodeName.toLowerCase() === name) index++
    }
    parts[parts.length] = name + ':nth-of-type(' + index + ')'
    element = element.parentElement
  }
  let path = 'body'
  for (let i = parts.length - 1; i >= 0; i--) path += ' > ' + parts[i]
  return path
}

export function anchorRoot(ctx: ReporterState) {
  return ctx.doc.querySelector('[data-comment-content]') || ctx.doc.body
}
