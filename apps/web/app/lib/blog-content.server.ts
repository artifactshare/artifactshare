import { BLOG_POSTS } from '~/lib/blog'
import { guideToc } from '~/lib/guide-content.server'
import { renderPageMarkdown } from '~/lib/markdown-renderer.server'

const SOURCES = import.meta.glob<string>('../blog/*.md', {
  query: '?raw',
  eager: true,
  import: 'default',
})

export function readBlogPost(slug: string) {
  const post = BLOG_POSTS.find((entry) => entry.slug === slug)
  const source = SOURCES[`../blog/${slug}.md`]
  if (!post || source === undefined)
    throw new Response('Not Found', { status: 404 })
  const html = renderPageMarkdown(source, 'ja')
  return { post, html, toc: guideToc(html) }
}
