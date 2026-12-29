import { PuzzlePieceIcon } from '@phosphor-icons/react'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import type { Locale } from '~/i18n/messages'
import { formatBytes } from '~/lib/format'
import { skillStarter } from '~/lib/skill-starters'
import { cn } from '@artifactshare/ui/utils'
import type { VersionSkillLabel } from '~/services/skill/skill-read.server'
import type { VersionRow } from './version-history-types'

type T = ReturnType<typeof useT>['t']

export function skillText(skill: VersionSkillLabel, t: T) {
  if (skill.kind === 'official') {
    const starter = skillStarter(skill.starter)
    const short = t(starter.short)
    return {
      name: t('vw.skillOfficialName', { name: short }),
      chipLabel: t('vw.skillOfficialChip', { name: short }),
      followed: t('history.skillOfficial', { name: t(starter.title) }),
    }
  }
  const vars = { name: skill.title, version: skill.version }
  return {
    name: skill.title,
    chipLabel: t('vw.skillChip', vars),
    followed: t('history.skill', vars),
  }
}

function VersionSkill({ skill, t }: { skill: VersionSkillLabel; t: T }) {
  const text = skillText(skill, t)
  return (
    <span
      className="inline-flex min-w-0 items-center gap-0.5"
      title={text.followed}
    >
      <PuzzlePieceIcon size={12} aria-hidden="true" className="shrink-0" />
      <span className="sr-only">{text.followed}</span>
      <span aria-hidden="true" className="min-w-0 truncate">
        {text.name}
      </span>
    </span>
  )
}

export function VersionRows({
  versions,
  locale,
  t,
  density = 'panel',
}: {
  versions: ReadonlyArray<VersionRow>
  locale: Locale
  t: T
  density?: 'panel' | 'popover'
}) {
  const formatRelative = useRelativeTime()
  if (versions.length === 0) {
    return (
      <p className="text-muted-foreground m-0 text-xs">{t('history.empty')}</p>
    )
  }

  return (
    <ul
      className={cn(
        'm-0 flex list-none flex-col p-0',
        density === 'popover' ? 'gap-1' : 'gap-1.5',
      )}
    >
      {versions.map((version) => {
        const destination = version.isCurrent
          ? '?'
          : `?version=${encodeURIComponent(version.id)}`
        return (
          <li
            className={cn(
              'flex flex-col gap-0.5 rounded-[var(--r-md)] border',
              density === 'popover'
                ? 'py-version-row-pad-block border-divider px-2'
                : 'border-border px-2.5 py-2',
              version.isDisplayed && 'border-link bg-link-soft',
            )}
            key={version.id}
          >
            <a
              href={destination}
              className="text-foreground -m-1 flex flex-col gap-0.5 rounded-[var(--r-sm)] p-1 no-underline"
              aria-current={version.isDisplayed ? 'page' : undefined}
            >
              <div className="flex items-center gap-1.5 text-sm">
                <strong>v{version.ordinal}</strong>
                {version.isCurrent ? (
                  <span className="bg-link-soft text-link-hover rounded-full px-1.5 py-px text-xs">
                    {t('history.current')}
                  </span>
                ) : null}
              </div>
              {version.label != null ? (
                <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
                  {version.label}
                </div>
              ) : null}
              <div className="text-muted-foreground flex gap-1.5 text-xs">
                {version.scheduledUpdate || version.createdByLabel ? (
                  <>
                    <span className="min-w-0 truncate">
                      {version.scheduledUpdate
                        ? t('history.scheduledUpdate')
                        : version.createdByLabel}
                    </span>
                    <span aria-hidden="true">·</span>
                  </>
                ) : null}
                <span className="shrink-0 whitespace-nowrap">
                  {formatRelative(version.createdAt, locale)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="shrink-0 whitespace-nowrap">
                  {formatBytes(version.sizeBytes)}
                </span>
                {version.skill ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <VersionSkill skill={version.skill} t={t} />
                  </>
                ) : null}
              </div>
            </a>
          </li>
        )
      })}
    </ul>
  )
}
