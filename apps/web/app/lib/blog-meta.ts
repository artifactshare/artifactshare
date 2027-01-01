import { BLOG_PATH, blogPostPath, type BLOG_POSTS } from './blog'
import { APEX_HOST } from './hosts'
import { socialMeta } from './social-meta'

const ORIGIN = `https://${APEX_HOST}`

function pageMeta(path: string, title: string, description: string) {
  const url = `${ORIGIN}${path}`
  return [
    { title: `${title} · Artifact Share` },
    { name: 'description', content: description },
    { tagName: 'link', rel: 'canonical', href: url },
    ...socialMeta({ title, description, url, image: `${ORIGIN}/og-image` }),
  ]
}

export function blogListMeta(title: string, description: string) {
  return pageMeta(BLOG_PATH, title, description)
}

export function blogPostMeta(post: (typeof BLOG_POSTS)[number]) {
  return [
    ...pageMeta(blogPostPath(post), post.title, post.description),
    {
      'script:ld+json': {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: post.title,
        datePublished: post.publishedDate,
        inLanguage: 'ja',
      },
    },
  ]
}
