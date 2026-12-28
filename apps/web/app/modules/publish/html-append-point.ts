const RAW_TEXT_ELEMENTS = new Set([
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
])
const oneCharPerByte = new TextDecoder('windows-1252')
const TOKEN = /<!--|<\/?([a-z][^\s/>]*)|<[!?/]/giu

export type HiddenAppendPoint = {
  kind: 'append-hidden'
  message: string
}

export function htmlAppendPoint(
  source: ArrayBuffer,
): { kind: 'ok'; at: number } | HiddenAppendPoint {
  const html = oneCharPerByte.decode(source)
  let bodyEnd: number | null = null
  let foreignDepth = 0
  const unclosed = (
    start: number,
    within: string,
  ): ReturnType<typeof htmlAppendPoint> =>
    bodyEnd === null
      ? {
          kind: 'append-hidden',
          message: `Nothing was appended: ${within} on line ${html.slice(0, start).split('\n').length} of the current source is never closed, so the browser hides everything after it, and appended content would not show.`,
        }
      : { kind: 'ok', at: bodyEnd }

  const token = new RegExp(TOKEN)
  for (let match = token.exec(html); match; match = token.exec(html)) {
    const start = match.index
    const name = match[1]?.toLowerCase()
    if (name === undefined) {
      const end = commentEnd(html, start, match[0])
      if (end === null) return unclosed(start, '<!--')
      token.lastIndex = end
      continue
    }
    const end = tagEnd(html, token.lastIndex)
    if (end === null) return unclosed(start, `<${name}>`)
    token.lastIndex = end
    const selfClosing = html[end - 2] === '/'
    const foreign = name === 'svg' || name === 'math'
    if (match[0][1] === '/') {
      if (/^<\/body[\t\n\f\r ]*>$/iu.test(html.slice(start, end)))
        bodyEnd = start
      if (foreign) foreignDepth = Math.max(0, foreignDepth - 1)
      continue
    }
    if (foreign && !selfClosing) foreignDepth += 1
    if (!RAW_TEXT_ELEMENTS.has(name) || (foreignDepth > 0 && selfClosing))
      continue
    const close = new RegExp(`</${name}(?=[\\s/>])`, 'giu')
    close.lastIndex = end
    const closing = close.exec(html)
    if (!closing) return unclosed(start, `<${name}>`)
    token.lastIndex = closing.index
  }
  return { kind: 'ok', at: bodyEnd ?? html.length }
}

function commentEnd(
  html: string,
  start: number,
  opening: string,
): number | null {
  if (opening !== '<!--') {
    const end = html.indexOf('>', start + 2)
    return end < 0 ? null : end + 1
  }
  const empty = /^-?>/u.exec(html.slice(start + 4, start + 6))
  if (empty) return start + 4 + empty[0].length
  const close = /--!?>/gu
  close.lastIndex = start + 4
  return close.exec(html) ? close.lastIndex : null
}

function tagEnd(html: string, from: number): number | null {
  for (let index = from; index < html.length; index += 1) {
    if (html[index] === '>') return index + 1
    if (html[index] !== '=') continue
    let value = index + 1
    while (/\s/u.test(html[value] ?? '')) value += 1
    const quote = html[value]
    if (quote !== '"' && quote !== "'") continue
    const close = html.indexOf(quote, value + 1)
    if (close < 0) return null
    index = close
  }
  return null
}
