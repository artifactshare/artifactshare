import { BlogListPage } from '~/components/app/blog-page'
import { blogListMeta } from '~/lib/blog-meta'
import { t } from '~/lib/i18n'
import { requireJapaneseRoute } from '~/lib/public-route-locale'
import type { Route } from './+types/blog._index'

export function loader({ params }: Route.LoaderArgs) {
  requireJapaneseRoute(params.locale)
  return null
}

export function meta() {
  return blogListMeta(t('ja', 'blog.title'), t('ja', 'blog.lead'))
}

export default function BlogIndexRoute() {
  return <BlogListPage />
}
