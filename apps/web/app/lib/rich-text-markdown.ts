const MARKDOWN_SYNTAX =
  /^#{1,6} \S|^\s*(?:```|~~~)|^\s*\|?\s*:?-{3,}:?\s*\||^\s*[-*+] \[[ xX]\] |\*\*[^\s*][^*\n]*\*\*|\[[^\]\n]+\]\(https?:/m

const STRUCTURE =
  'h1,h2,h3,h4,h5,h6,ul,ol,table,pre,blockquote,a[href],strong,b,em,i,del,s,code'

export function richTextFromClipboard(data: DataTransfer): Document | null {
  const html = data.getData('text/html')
  if (!html || MARKDOWN_SYNTAX.test(data.getData('text/plain'))) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  normalize(doc)
  return doc.body.querySelector(STRUCTURE) ? doc : null
}

export async function richTextToMarkdown(doc: Document): Promise<string> {
  const { default: TurndownService } = await import('turndown')
  const service = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    hr: '---',
  })
  service.remove(['script', 'style', 'title', 'noscript', 'button'])
  service.addRule('strikethrough', {
    filter: ['del', 's'],
    replacement: (content) => (content.trim() ? `~~${content}~~` : content),
  })
  service.addRule('checkbox', {
    filter: (node) => node.nodeName === 'INPUT',
    replacement: (_content, node) => {
      const input = node as HTMLInputElement
      if (input.getAttribute('type') !== 'checkbox') return ''
      return input.hasAttribute('checked') ? '[x] ' : '[ ] '
    },
  })
  service.addRule('listItem', {
    filter: 'li',
    replacement: (content, node) => {
      const marker = listMarker(node as HTMLElement)
      const body = content
        .trim()
        .replace(/^(\[[ x]\])\s+/, '$1 ')
        .replace(/\n(?=[^\n])/g, `\n${' '.repeat(marker.length)}`)
      return `${marker}${body}${node.nextSibling ? '\n' : ''}`
    },
  })
  service.addRule('table', {
    filter: (node) =>
      node.nodeName === 'TABLE' && node.querySelector('table') === null,
    replacement: (_content, node) => {
      const rows = Array.from((node as HTMLTableElement).rows, (row) =>
        Array.from(row.cells, (cell) =>
          service
            .turndown(cell.innerHTML)
            .replace(/\s*\n\s*/g, ' ')
            .replace(/\|/g, '\\|'),
        ),
      )
      return `\n\n${markdownTable(rows)}\n\n`
    },
  })
  return service.turndown(doc.body).trim()
}

function listMarker(item: HTMLElement) {
  const list = item.parentElement
  if (list?.nodeName !== 'OL') return '- '
  const start = Number(list.getAttribute('start') ?? 1)
  return `${start + Array.from(list.children).indexOf(item)}. `
}

function markdownTable(rows: string[][]) {
  const width = Math.max(0, ...rows.map((row) => row.length))
  const [head, ...body] = rows
  if (!head || width === 0) return ''
  const line = (row: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ')} |`
  const rule = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`
  return [line(head), rule, ...body.map(line)].join('\n')
}

function normalize(doc: Document) {
  for (const wrapper of doc.querySelectorAll<HTMLElement>('b, strong'))
    if (/^(?:normal|400)$/.test(wrapper.style.fontWeight)) unwrap(wrapper)
  for (const span of doc.querySelectorAll<HTMLElement>('span[style]')) {
    if (span.closest('h1,h2,h3,h4,h5,h6,pre,code,th,strong,b')) continue
    if (/^(?:bold|[6-9]00)$/.test(span.style.fontWeight))
      span.replaceWith(rename(span, 'strong'))
  }
  for (const link of doc.querySelectorAll('a'))
    if (!/^(?:https?:|mailto:)/i.test(link.getAttribute('href') ?? ''))
      unwrap(link)
  for (const image of doc.querySelectorAll('img'))
    if (!/^https?:/i.test(image.getAttribute('src') ?? '')) image.remove()
  for (const block of doc.querySelectorAll('pre')) {
    const code = block.querySelector('code')
    if (code) block.replaceChildren(code)
  }
  for (const paragraph of doc.querySelectorAll('li > p:only-of-type'))
    unwrap(paragraph)
}

function unwrap(element: Element) {
  element.replaceWith(...Array.from(element.childNodes))
}

function rename(element: Element, name: string) {
  const next = element.ownerDocument.createElement(name)
  while (element.firstChild) next.appendChild(element.firstChild)
  return next
}
