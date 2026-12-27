import { extractTitleFromMarkdown } from './extract-title'

export function pastedMarkdownFile(text: string): File {
  const title = extractTitleFromMarkdown(text) ?? /\S.*/.exec(text)?.[0] ?? ''
  return new File([text], `${safeFileStem(title) || 'markdown'}.md`, {
    type: 'text/markdown',
  })
}

function safeFileStem(title: string): string {
  const words = title.replace(/[/\\#?:*"<>|\p{Cc}\s]+/gu, ' ')
  const [capped = ''] = /^.{0,80}/su.exec(trimSpacesAndDots(words)) ?? []
  return trimSpacesAndDots(capped)
}

function trimSpacesAndDots(value: string): string {
  return value.replace(/^[ .]+|[ .]+$/g, '')
}
