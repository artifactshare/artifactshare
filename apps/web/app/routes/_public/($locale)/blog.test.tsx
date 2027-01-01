import { expect, test } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { BLOG_POSTS, blogPostPath } from '~/lib/blog'
import BlogIndexRoute, { loader as listLoader } from './blog._index'
import BlogPostRoute, { loader as postLoader } from './blog.$slug'

const open = (locale: string | undefined, slug: string) =>
  postLoader({ params: { locale, slug } } as never)

test.each(BLOG_POSTS)('the list links to $slug, which has a body', (post) => {
  const list = renderLocaleMarkup(<BlogIndexRoute />, { locale: 'ja' })
  expect(list).toContain(`href="${blogPostPath(post)}"`)

  const loaderData = open('ja', post.slug)
  const page = renderLocaleMarkup(
    <BlogPostRoute
      {...({ loaderData } as unknown as Parameters<typeof BlogPostRoute>[0])}
    />,
    { locale: 'ja' },
  )
  expect(page.match(/<h1/g)).toHaveLength(1)
  expect(loaderData.toc.length).toBeGreaterThan(0)
  for (const { id } of loaderData.toc) expect(page).toContain(`<h2 id="${id}"`)
})

test('an unknown post and the English paths are not found', () => {
  const notFound = expect.objectContaining({ status: 404 })
  const slug = BLOG_POSTS[0].slug
  const attempts = [
    () => open('ja', 'unknown'),
    () => open(undefined, slug),
    () => listLoader({ params: {} } as never),
  ]
  for (const attempt of attempts) {
    let thrown: unknown
    try {
      attempt()
    } catch (error) {
      thrown = error
    }
    expect(thrown).toEqual(notFound)
  }
})
