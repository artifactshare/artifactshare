type BlogPost = {
  slug: string
  title: string
  description: string
  publishedDate: string
}

export const BLOG_PATH = '/ja/blog'

export const BLOG_POSTS: readonly [BlogPost, ...BlogPost[]] = [
  {
    slug: 'readable-documents-with-ai',
    title: '社員に配る案内を、AI に最初から読みやすく作らせる方法',
    description:
      '社員に配る案内を AI に作らせるとき、最初の指示に何を書けば読みやすくなるのか、1Password の設定案内を 28 本作って比べました。そのまま使える指示文と、配ったあとに同じ URL で直す方法も紹介します。',
    publishedDate: '2027-01-14',
  },
]

export function blogPostPath({ slug }: BlogPost): string {
  return `${BLOG_PATH}/${slug}`
}

const BLOG_PATHS = new Set([BLOG_PATH, ...BLOG_POSTS.map(blogPostPath)])

export function isBlogPath(pathname: string): boolean {
  return BLOG_PATHS.has(pathname)
}
