import { ArrowSquareOutIcon, CaretRightIcon } from '@phosphor-icons/react'
import type { ComponentProps } from 'react'
import { Link } from 'react-router'
import { useT } from '~/hooks/use-t'
import type { Locale, TKey } from '~/i18n/messages'
import { SKILL_USE_PATH, skillStarter } from '~/lib/skill-starters'
import type { VersionSkillLabel } from '~/services/skill/skill-read.server'
import {
  isShowcaseOf,
  showcaseUrl,
} from '~/routes/_protected/+lib/skill-starters'

type VersionSkillLink = {
  label: TKey
  href: string
  target: 'new-tab' | 'page' | 'route'
}

export function versionSkillLinks(
  skill: VersionSkillLabel,
  {
    artifactId,
    appOrigin,
    locale,
  }: {
    artifactId: string | undefined
    appOrigin: string | undefined
    locale: Locale
  },
): VersionSkillLink[] {
  if (skill.kind !== 'official')
    return [
      skill.kind === 'catalog'
        ? {
            label: 'vw.skillOpen',
            href: `/skills/${skill.id}`,
            target: 'route',
          }
        : {
            label: 'vw.skillOpenFile',
            href: `/a/${skill.id}`,
            target: 'route',
          },
    ]
  const starter = skillStarter(skill.starter)
  const use: VersionSkillLink = {
    label: 'vw.skillOfficialUse',
    href: appOrigin ? new URL(SKILL_USE_PATH, appOrigin).href : SKILL_USE_PATH,
    target: 'page',
  }
  if (isShowcaseOf(starter.id, artifactId)) return [use]
  return [
    {
      label: 'vw.skillOfficialSample',
      href: showcaseUrl(starter.id, locale),
      target: 'new-tab',
    },
    use,
  ]
}

export function SkillLinkAnchor({
  link,
  placement,
  ...props
}: {
  link: VersionSkillLink
  placement: 'popover' | 'menu'
} & Omit<ComponentProps<'a'>, 'href'>) {
  const { t } = useT()
  const label = t(link.label)
  const caret =
    placement === 'popover' ? (
      <CaretRightIcon size={16} aria-hidden="true" />
    ) : null
  if (link.target === 'route')
    return (
      <Link to={link.href} {...props}>
        {label}
        {caret}
      </Link>
    )
  if (link.target === 'page')
    return (
      <a href={link.href} {...props}>
        {label}
        {caret}
      </a>
    )
  const icon = <ArrowSquareOutIcon size={16} aria-hidden="true" />
  return (
    <a href={link.href} target="_blank" rel="noopener" {...props}>
      {placement === 'menu' ? icon : null}
      <span>
        {label}
        <span className="sr-only">{t('vw.skillOfficialSampleNewTab')}</span>
      </span>
      {placement === 'popover' ? icon : null}
    </a>
  )
}
