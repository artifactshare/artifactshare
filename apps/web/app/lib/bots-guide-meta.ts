import type { Locale } from '~/i18n/messages'
import { APEX_HOST } from './hosts'

const BASE = `https://${APEX_HOST}`
const BASE_PATH = '/guides/bots'

export function botsGuideMeta(locale: Locale) {
  const canonical = locale === 'ja' ? `/ja${BASE_PATH}` : BASE_PATH
  const title =
    locale === 'ja' ? 'bot とプロジェクトのロール' : 'Bots and project roles'
  const description =
    locale === 'ja'
      ? 'プロジェクトのロールの決まり方と、bot をプロジェクトへ追加する方法、bot の作成・責任者・停止について説明します。'
      : 'How a project role is decided, how to add a bot to a project, and how bots are created, owned, and stopped.'
  return [
    { title },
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
