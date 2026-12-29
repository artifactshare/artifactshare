import { InfoIcon, WarningIcon } from '@phosphor-icons/react'
import { useState, type ReactNode } from 'react'
import { useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { Badge } from '@artifactshare/ui/badge'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import type { TKey } from '~/i18n/messages'
import type { FollowProblem } from '~/lib/skill-source-form'
import {
  saveSkillSource,
  type SaveDefaultSkillResult,
} from '~/lib/skill-default'
import type { SkillPageSource } from '~/services/skill/skill-page.server'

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
  const checkedAt = formatRelative(source.checkedAt, locale)
  return (
    <PanelSection id="skill-panel-source" title={t('skill.panel.source')}>
      <SourceMode skillId={skillId} source={source} canChange={canChange} />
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
      {source.problem && source.problem !== 'rolled-back' ? (
        <SourceProblemNote problem={source.problem} />
      ) : null}
    </PanelSection>
  )
}

const FOLLOW_PROBLEM_KEYS = {
  'github-unreachable': 'skill.panel.problem.githubUnreachable',
  'repository-unavailable': 'skill.panel.problem.repositoryUnavailable',
  'github-app-unavailable': 'skill.panel.problem.githubAppUnavailable',
  'ref-not-found': 'skill.panel.problem.refNotFound',
  'folder-not-found': 'skill.panel.problem.folderNotFound',
  'folder-too-large': 'skill.panel.problem.folderTooLarge',
  'invalid-skill': 'skill.panel.problem.invalidSkill',
  'follower-lost-access': 'skill.panel.problem.followerLostAccess',
  'publish-failed': 'skill.panel.problem.publishFailed',
  'check-failed': 'skill.panel.problem.checkFailed',
} as const satisfies Record<Exclude<FollowProblem, 'rolled-back'>, TKey>

const RETRIES_ON_ITS_OWN: ReadonlySet<FollowProblem> = new Set([
  'github-unreachable',
  'publish-failed',
  'check-failed',
])

function SourceProblemNote({
  problem,
}: {
  problem: Exclude<FollowProblem, 'rolled-back'>
}) {
  const { t } = useT()
  const warning = !RETRIES_ON_ITS_OWN.has(problem)
  const Icon = warning ? WarningIcon : InfoIcon
  return (
    <Inline gap="1" align="start">
      <Icon
        size={16}
        aria-hidden="true"
        className={`${warning ? 'text-warning' : 'text-muted-foreground'} mt-0.5 shrink-0`}
      />
      <p
        className={`${warning ? 'text-foreground' : 'text-muted-foreground'} m-0 text-sm text-pretty`}
      >
        {t(FOLLOW_PROBLEM_KEYS[problem])}
      </p>
    </Inline>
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
  saving?: TKey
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
            pending={saving}
            pendingLabel={t(labels.saving ?? 'settings.saving')}
            onClick={() => void toggle()}
          >
            {t(isDefault ? labels.clear : labels.set)}
          </Button>
        ) : null}
      </Inline>
      <p role="status" className="sr-only">
        {saving ? t(labels.saving ?? 'settings.saving') : null}
      </p>
      {errorKey ? (
        <p role="alert" className="text-destructive m-0 text-xs">
          {t(errorKey)}
        </p>
      ) : null}
    </>
  )
}

function SourceStatus({ source }: { source: SkillPageSource }) {
  const { t } = useT()
  if (!source.follows)
    return <Badge variant="outline">{t('skill.panel.pinned')}</Badge>
  const problem = source.problem === 'rolled-back' ? null : source.problem
  if (problem === null)
    return <Badge variant="success">{t('skill.panel.following')}</Badge>
  return RETRIES_ON_ITS_OWN.has(problem) ? (
    <Badge variant="muted">{t('skill.panel.following')}</Badge>
  ) : (
    <Badge variant="warning">
      <WarningIcon weight="bold" aria-hidden="true" />
      {t('skill.panel.stuck')}
    </Badge>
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
  const [saving, setSaving] = useState<'mode' | 'update' | null>(null)
  const [errorKey, setErrorKey] = useState<TKey | null>(null)

  async function change(
    request: { follows: boolean } | { update: 'newer-commit' },
    done: TKey,
  ) {
    setSaving('follows' in request ? 'mode' : 'update')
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
      setSaving(null)
    }
  }

  return (
    <Stack gap="2">
      <Inline gap="2" align="center" justify="between" wrap>
        <SourceStatus source={source} />
        {canChange ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving === 'update'}
            pending={saving === 'mode'}
            pendingLabel={t('settings.saving')}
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
                disabled={saving === 'mode'}
                pending={saving === 'update'}
                pendingLabel={t('skill.panel.updating')}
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
