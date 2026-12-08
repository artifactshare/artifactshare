import type { Locale } from '~/i18n/messages'
import { guidesHubContent } from './guides-hub-content'
import { APEX_HOST } from './hosts'

const BASE = `https://${APEX_HOST}`
const BASE_PATH = '/guides'

export function guidesHubMeta(locale: Locale) {
  const { title, description } = guidesHubContent(locale)
  const canonical = locale === 'ja' ? `/ja${BASE_PATH}` : BASE_PATH
  return [
    { title: `${title} · Artifact Share` },
    { name: 'description', content: description },
    { tagName: 'link', rel: 'canonical', href: `${BASE}${canonical}` },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'en',
      href: `${BASE}${BASE_PATH}`,
    },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'ja',
      href: `${BASE}/ja${BASE_PATH}`,
    },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'x-default',
      href: `${BASE}${BASE_PATH}`,
    },
  ]
}
