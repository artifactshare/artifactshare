import type { Locale } from '~/i18n/messages'
import { withLang } from './connect-link'
import { guideCopy, guideMarkdownPath, type GuideSlug } from './guides'
import { guidesHubContent } from './guides-hub-content'
import { APEX_HOST } from './hosts'

const PRODUCT_NAME = 'Artifact Share'

function pageMeta(
  path: string,
  locale: Locale,
  { title, description }: { title: string; description: string },
) {
  const url = (code: Locale) => `https://${APEX_HOST}${withLang(path, code)}`
  const alternate = { tagName: 'link', rel: 'alternate' }
  return [
    {
      title: title.includes(PRODUCT_NAME)
        ? title
        : `${title} · ${PRODUCT_NAME}`,
    },
    { name: 'description', content: description },
    { tagName: 'link', rel: 'canonical', href: url(locale) },
    { ...alternate, hrefLang: 'en', href: url('en') },
    { ...alternate, hrefLang: 'ja', href: url('ja') },
    { ...alternate, hrefLang: 'x-default', href: url('en') },
  ]
}

export function guidesHubMeta(locale: Locale) {
  return pageMeta('/guides', locale, guidesHubContent(locale))
}

export function guideMeta(slug: GuideSlug, locale: Locale) {
  return [
    ...pageMeta(`/guides/${slug}`, locale, guideCopy(slug, locale)),
    {
      tagName: 'link',
      rel: 'alternate',
      type: 'text/markdown',
      href: `https://${APEX_HOST}${guideMarkdownPath(slug, locale)}`,
    },
  ]
}
