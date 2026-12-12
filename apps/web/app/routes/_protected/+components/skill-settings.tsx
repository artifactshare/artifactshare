import { InfoIcon, WarningIcon } from '@phosphor-icons/react'
import { useState, type ReactNode } from 'react'
import { useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import { useHydrated } from '~/hooks/use-hydrated'
import type { TKey } from '~/i18n/messages'
import {
  saveSkillSource,
  type SaveDefaultSkillResult,
} from '~/lib/skill-default'
import type { SkillPageSource } from '~/services/skill/skill-page.server'

const bodyTextClassName = 'text-muted-foreground text-sm text-pretty'
const linkClassName =
  'text-link text-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

function PanelSection({
  id,
  title,
  aside,
  children,
}: {
  id: string
  title: string
  aside?: string
  children: ReactNode
}) {
  return (
    <Stack gap="2" asChild>
      <section aria-labelledby={id}>
        <Inline gap="2" align="center">
          <h3 id={id} className="text-foreground text-sm font-semibold">
            {title}
          </h3>
          {aside ? (
            <span className="text-muted-foreground text-xs">{aside}</span>
          ) : null}
        </Inline>
        {children}
      </section>
    </Stack>
  )
}

export function SourceSection({
  skillId,
  source,
  canChange,
}: {
  skillId: string
  source: SkillPageSource
  canChange: boolean
}) {
  const { t, locale } = useT()
  const formatRelative = useRelativeTime()
  const hydrated = useHydrated()
  const checkedAt = hydrated
    ? formatRelative(source.checkedAt, locale)
    : `${source.checkedAt.slice(0, 16).replace('T', ' ')} UTC`
  return (
    <PanelSection id="skill-panel-source" title={t('skill.panel.source')}>
      <Stack gap="1">
        <a
          href={source.folderUrl}
          target="_blank"
          rel="noreferrer"
          className={`${linkClassName} font-mono text-xs wrap-break-word`}
        >
          {source.label}
        </a>
        <p className="text-muted-foreground m-0 text-xs">
          <a
            href={source.commitUrl}
            target="_blank"
            rel="noreferrer"
            className="focus-visible:outline-ring underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {t('skill.panel.sourceCommit', {
              commit: source.commit.slice(0, 7),
            })}
          </a>
          {' · '}
          <time dateTime={source.checkedAt}>
            {t('skill.panel.sourceChecked', { when: checkedAt })}
          </time>
        </p>
      </Stack>
      {source.rolledBack ? (
        <Notice
          title={t('skill.panel.rolledBack')}
          link={{
            href: source.rolledBack.commitUrl,
            label: t('skill.panel.viewCommit'),
          }}
        >
          <p className={noticeDetailClassName}>
            {t('skill.panel.rolledBackHelp', {
              commit: source.rolledBack.commit.slice(0, 7),
            })}
          </p>
        </Notice>
      ) : null}
      {source.problem ? (
        <Stack gap="1">
          <Inline gap="1" align="start">
            <WarningIcon
              size={16}
              aria-hidden="true"
              className="text-warning mt-0.5 shrink-0"
            />
            <p className="text-warning m-0 text-sm font-medium">
              {t('skill.panel.sourceProblem')}
            </p>
          </Inline>
          <p
            lang="en"
            className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
          >
            {source.problem}
          </p>
        </Stack>
      ) : null}
      <SourceMode skillId={skillId} source={source} canChange={canChange} />
    </PanelSection>
  )
}

const noticeDetailClassName =
  'text-muted-foreground m-0 text-xs leading-5 text-pretty'

function Notice({
  title,
  link,
  tone = 'warning',
  children,
}: {
  title: string
  link: { href: string; label: string }
  tone?: 'warning' | 'info'
  children: ReactNode
}) {
  const Icon = tone === 'warning' ? WarningIcon : InfoIcon
  const toneClassName = tone === 'warning' ? 'text-warning' : 'text-foreground'
  return (
    <Stack gap="1">
      <Inline gap="1" align="start">
        <Icon
          size={16}
          aria-hidden="true"
          className={`${tone === 'warning' ? 'text-warning' : 'text-link'} mt-0.5 shrink-0`}
        />
        <p className={`${toneClassName} m-0 text-sm font-medium text-pretty`}>
          {title}{' '}
          <a
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className={`${linkClassName} font-normal`}
          >
            {link.label}
          </a>
        </p>
      </Inline>
      <Stack gap="1" className="pl-5">
        {children}
      </Stack>
    </Stack>
  )
}

export type DefaultLabels = {
  status: TKey
  notDefault: TKey
  set: TKey
  clear: TKey
  setDone: TKey
  clearDone: TKey
}

export function DefaultRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-foreground text-sm font-medium">{label}</dt>
      <dd className="m-0 flex flex-col gap-1">{children}</dd>
    </div>
  )
}

export function DefaultControl({
  isDefault,
  canChange,
  save,
  labels,
}: {
  isDefault: boolean
  canChange: boolean
  save: (on: boolean) => Promise<SaveDefaultSkillResult>
  labels: DefaultLabels
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [saving, setSaving] = useState(false)
  const [errorKey, setErrorKey] = useState<TKey | null>(null)

  async function toggle() {
    setSaving(true)
    setErrorKey(null)
    try {
      const result = await save(!isDefault)
      if (!result.ok) {
        setErrorKey(result.errorKey)
        return
      }
      await revalidator.revalidate()
      toast.success(t(isDefault ? labels.clearDone : labels.setDone))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Inline gap="2" align="center" justify="between" wrap>
        {isDefault || !canChange ? (
          <span className="text-foreground text-sm">
            {t(isDefault ? labels.status : labels.notDefault)}
          </span>
        ) : null}
        {canChange ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => void toggle()}
          >
            {t(isDefault ? labels.clear : labels.set)}
          </Button>
        ) : null}
      </Inline>
      {errorKey ? (
        <p role="alert" className="text-destructive m-0 text-xs">
          {t(errorKey)}
        </p>
      ) : null}
    </>
  )
}

function SourceMode({
  skillId,
  source,
  canChange,
}: {
  skillId: string
  source: SkillPageSource
  canChange: boolean
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [saving, setSaving] = useState(false)
  const [errorKey, setErrorKey] = useState<TKey | null>(null)

  async function change(
    request: { follows: boolean } | { update: 'newer-commit' },
    done: TKey,
  ) {
    setSaving(true)
    setErrorKey(null)
    try {
      const result = await saveSkillSource(skillId, request)
      if (!result.ok) {
        setErrorKey(result.errorKey)
        return
      }
      await revalidator.revalidate()
      toast.success(t(done))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Stack gap="2">
      <Inline gap="2" align="center" justify="between" wrap>
        <Badge variant={source.follows ? 'muted' : 'outline'}>
          {t(source.follows ? 'skill.panel.following' : 'skill.panel.pinned')}
        </Badge>
        {canChange ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() =>
              void change(
                { follows: !source.follows },
                source.follows
                  ? 'skill.panel.pinnedDone'
                  : 'skill.panel.followingDone',
              )
            }
          >
            {t(source.follows ? 'skill.panel.pin' : 'skill.panel.follow')}
          </Button>
        ) : null}
      </Inline>
      <p className={bodyTextClassName}>
        {t(
          source.follows
            ? 'skill.panel.followingHelp'
            : 'skill.panel.pinnedHelp',
        )}
      </p>
      {source.newer ? (
        <Notice
          tone="info"
          title={t('skill.panel.newer', {
            commit: source.newer.commit.slice(0, 7),
          })}
          link={{
            href: source.newer.compareUrl,
            label: t('skill.panel.viewChanges'),
          }}
        >
          {canChange ? (
            <Inline gap="2" align="center">
              <Button
                type="button"
                size="sm"
                disabled={saving}
                onClick={() =>
                  void change({ update: 'newer-commit' }, 'skill.panel.updated')
                }
              >
                {t('skill.panel.update')}
              </Button>
            </Inline>
          ) : (
            <p className={noticeDetailClassName}>
              {t('skill.panel.newerReader')}
            </p>
          )}
        </Notice>
      ) : null}
      {errorKey ? (
        <p role="alert" className="text-destructive m-0 text-xs">
          {t(errorKey)}
        </p>
      ) : null}
    </Stack>
  )
}
