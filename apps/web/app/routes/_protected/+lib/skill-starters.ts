import type { Locale } from '~/i18n/messages'
import type { SkillStarterId } from '~/lib/skill-starters'

export const SKILL_SHOWCASE_URLS: Record<
  SkillStarterId,
  Record<Locale, string>
> = {
  carbon: {
    en: 'https://m5w094undm.artifactshare.link/',
    ja: 'https://yigcljr4gc.artifactshare.link/',
  },
  fluent: {
    en: 'https://8lkt164q0h.artifactshare.link/',
    ja: 'https://27rkyva7v2.artifactshare.link/',
  },
  dads: {
    en: 'https://404zdk0982.artifactshare.link/',
    ja: 'https://gf9ldfzkjq.artifactshare.link/',
  },
}

export function showcaseUrl(starterId: SkillStarterId, locale: Locale): string {
  return SKILL_SHOWCASE_URLS[starterId][locale]
}

export function isShowcaseOf(
  starterId: SkillStarterId,
  artifactId: string | undefined,
): boolean {
  return Object.values(SKILL_SHOWCASE_URLS[starterId]).some(
    (url) => new URL(url).hostname.split('.')[0] === artifactId,
  )
}
