import { anchorIgnoreAttribute } from './anchor-engine.js'
import type { ReporterState } from './state.js'

export function updateMarkdownToc(ctx: ReporterState) {
  let body = ctx.doc.body
  if (
    !body ||
    !body.hasAttribute('data-artifact-markdown') ||
    body.hasAttribute('data-md-outline-version')
  )
    return
  let links = ctx.doc.querySelectorAll('.md-toc a[href^="#"]')
  let firstLink = links[0]
  if (!firstLink) return
  let activeId: string | null = null
  for (let index = 0; index < links.length; index++) {
    let link = links[index]
    if (!link) continue
    let id = link.getAttribute('href')!.slice(1)
    let heading = ctx.doc.getElementById(id)
    if (heading && heading.getBoundingClientRect().top <= 96) activeId = id
  }
  if (!activeId) activeId = firstLink.getAttribute('href')!.slice(1)
  for (let linkIndex = 0; linkIndex < links.length; linkIndex++) {
    let link = links[linkIndex]
    if (!link) continue
    if (link.getAttribute('href')!.slice(1) === activeId) {
      link.setAttribute('aria-current', 'location')
    } else {
      link.removeAttribute('aria-current')
    }
  }
}
export function installCodeCopy(ctx: ReporterState) {
  ctx.doc.addEventListener('click', function (event) {
    let target = event.target as Element | null
    let button = target && target.closest && target.closest('[data-code-copy]')
    if (!button) return
    let block = button.closest('.md-code-block')
    let code = block && block.querySelector('pre code')
    if (!code) return
    event.preventDefault()
    event.stopPropagation()

    if (!button.hasAttribute('data-copy-label')) {
      button.setAttribute('data-copy-label', button.textContent || 'Copy')
      button.setAttribute(
        'data-copy-aria-label',
        button.getAttribute('aria-label') || 'Copy code',
      )
    }
    let label = button.getAttribute('data-copy-label')
    let ariaLabel = button.getAttribute('data-copy-aria-label')
    let copied = function () {
      button.textContent = button.getAttribute('data-copied-label') || 'Copied'
      button.setAttribute(
        'aria-label',
        button.getAttribute('data-copied-aria-label') || 'Code copied',
      )
      ctx.win.setTimeout(function () {
        button.textContent = label
        button.setAttribute('aria-label', ariaLabel || 'Copy code')
      }, 1500)
    }
    let fallback = function () {
      let textarea = ctx.doc.createElement('textarea')
      textarea.setAttribute(anchorIgnoreAttribute(), '')
      textarea.value = code.textContent || ''
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      ctx.doc.body.appendChild(textarea)
      textarea.select()
      try {
        if (ctx.doc.execCommand('copy')) copied()
      } catch (error) {}
      textarea.remove()
    }
    if (ctx.win.navigator.clipboard && ctx.win.navigator.clipboard.writeText) {
      ctx.win.navigator.clipboard
        .writeText(code.textContent || '')
        .then(copied, fallback)
    } else {
      fallback()
    }
  })
}
