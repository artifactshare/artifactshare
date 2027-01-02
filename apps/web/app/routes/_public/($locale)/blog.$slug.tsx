import { BlogPostPage } from '~/components/app/blog-page'
import { readBlogPost } from '~/lib/blog-content.server'
import { blogPostMeta } from '~/lib/blog-meta'
import { requireJapaneseRoute } from '~/lib/public-route-locale'
import type { Route } from './+types/blog.$slug'

export function loader({ params }: Route.LoaderArgs) {
  requireJapaneseRoute(params.locale)
  return readBlogPost(params.slug)
}

export function meta({ loaderData }: Route.MetaArgs) {
  return loaderData ? blogPostMeta(loaderData.post) : []
}

export default function BlogPostRoute({ loaderData }: Route.ComponentProps) {
  return <BlogPostPage {...loaderData} />
}
