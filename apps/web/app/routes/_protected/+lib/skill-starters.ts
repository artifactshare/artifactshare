import type { SkillStarterId } from '~/lib/skill-starters'

export const SKILL_SHOWCASE_URLS: Record<SkillStarterId, string> = {
  carbon: 'https://yigcljr4gc.artifactshare.link/',
  fluent: 'https://27rkyva7v2.artifactshare.link/',
  dads: 'https://gf9ldfzkjq.artifactshare.link/',
}

export function isShowcaseOf(
  showcaseUrl: string,
  artifactId: string | undefined,
): boolean {
  return new URL(showcaseUrl).hostname.split('.')[0] === artifactId
}
