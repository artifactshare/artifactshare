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
    title: '社員に配る案内を、AI に図入りで読みやすく作らせる方法',
    description:
      'AI に社員向けの案内を作らせると、文字ばかりになりがちです。図と絵を見ながら進められる案内に変える指示文を、1Password の設定案内を例に紹介します。社内への配り方と、配ったあとの直し方も説明します。',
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
