import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Link, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { AppSectionHeader } from '~/components/app/app-section-header'
import { useRelativeTime } from '~/components/app/render-clock'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { restoreSkillVersion } from '~/lib/skill-default'
import type {
  SkillPageDetails,
  SkillPageVersion,
} from '~/services/skill/skill-page.server'
import { ConfirmActionDialog } from '../settings/+components/confirm-action-dialog'

const NEWEST_VERSION_ID = 'skill-version-newest'
const helpClassName = 'text-muted-foreground m-0 text-xs leading-5 text-pretty'

function focusOnMount(node: HTMLElement | null) {
  node?.focus()
}

function restoreButtonId(number: number): string {
  return `skill-version-restore-${number}`
}

export function SkillVersionsSection({
  skillId,
  versions,
  canRestore,
  follows,
}: {
  skillId: string
  versions: SkillPageDetails['versions']
  canRestore: boolean
  follows: boolean
}) {
  const { t, locale } = useT()
  const formatRelative = useRelativeTime()
  const [restoring, setRestoring] = useState<SkillPageVersion | null>(null)
  const [restoredTo, setRestoredTo] = useState<number | null>(null)
  const newest = versions.shown[0]?.number ?? 0
  return (
    <section
      aria-labelledby="skill-versions-title"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <AppSectionHeader
          titleId="skill-versions-title"
          title={t('skills.detail.versions.title')}
          count={String(versions.total)}
          className="mb-0"
        />
        <p className={helpClassName}>{t('skills.detail.versions.help')}</p>
      </div>
      <ul className="border-divider m-0 list-none border-t p-0">
        {versions.shown.map((version) => (
          <li
            key={version.id}
            className="border-divider flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-1 py-3"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-center gap-2">
                <Link
                  id={version.number === newest ? NEWEST_VERSION_ID : undefined}
                  ref={version.number === restoredTo ? focusOnMount : undefined}
                  to={`/a/${skillId}?version=${encodeURIComponent(version.id)}`}
                  className="text-foreground focus-visible:outline-ring text-sm font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  v{version.number}
                </Link>
                {version.current ? (
                  <Badge variant="info">{t('history.current')}</Badge>
                ) : null}
              </span>
              <span className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                {[
                  version.publishedBy,
                  formatRelative(version.publishedAt, locale),
                  version.commit
                    ? t('skills.detail.versions.commit', {
                        commit: version.commit.slice(0, 7),
                      })
                    : null,
                  version.sameAs !== null
                    ? t('skills.detail.versions.sameAs', {
                        n: String(version.sameAs),
                      })
                    : null,
                  !version.current && version.sameAsCurrent
                    ? t('skills.detail.versions.sameAsCurrent')
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
            {canRestore && !version.sameAsCurrent ? (
              <Button
                id={restoreButtonId(version.number)}
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                aria-label={t('skills.detail.versions.restoreLabel', {
                  n: String(version.number),
                })}
                onClick={() => setRestoring(version)}
              >
                <ArrowCounterClockwiseIcon weight="bold" aria-hidden="true" />
                {t('skills.detail.versions.restore')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {versions.total > versions.shown.length ? (
        <p className={helpClassName}>
          {t('skills.detail.versions.older', {
            shown: String(versions.shown.length),
          })}
        </p>
      ) : null}
      {restoring ? (
        <RestoreVersionDialog
          skillId={skillId}
          version={restoring.number}
          next={newest + 1}
          follows={follows}
          onRestored={setRestoredTo}
          onClose={() => setRestoring(null)}
        />
      ) : null}
    </section>
  )
}

function RestoreVersionDialog({
  skillId,
  version,
  next,
  follows,
  onRestored,
  onClose,
}: {
  skillId: string
  version: number
  next: number
  follows: boolean
  onRestored: (number: number) => void
  onClose: () => void
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [saving, setSaving] = useState(false)
  const [errorKey, setErrorKey] = useState<TKey | null>(null)
  const n = String(version)
  async function restore() {
    setSaving(true)
    setErrorKey(null)
    try {
      const result = await restoreSkillVersion(skillId, { version })
      if (!result.ok) {
        setErrorKey(result.errorKey)
        return
      }
      const { restored } = result
      if (restored.changed) onRestored(restored.version_number)
      await revalidator.revalidate()
      toast.success(
        restored.changed
          ? t(
              restored.stopped_following
                ? 'skills.detail.versions.restoredPinned'
                : 'skills.detail.versions.restored',
              { n, next: String(restored.version_number) },
            )
          : t('skills.detail.versions.same', { n }),
      )
      onClose()
    } finally {
      setSaving(false)
    }
  }
  return (
    <ConfirmActionDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        void restore()
      }}
      awaitResult
      returnFocusId={restoreButtonId(version)}
      fallbackFocusId={NEWEST_VERSION_ID}
      title={t('skills.detail.versions.dialog.title', { n })}
      description={t('skills.detail.versions.dialog.everyone', { n })}
      action={t('skills.detail.versions.dialog.action', { n })}
      pending={saving}
      pendingLabel={t('skills.detail.versions.dialog.pending')}
      result={
        <>
          <ul className="text-muted-foreground m-0 flex list-disc flex-col gap-[var(--spacing-1)] pl-[var(--spacing-5)] text-sm">
            <li>
              {t('skills.detail.versions.dialog.body', {
                n,
                next: String(next),
              })}
            </li>
            {follows ? (
              <li>{t('skills.detail.versions.dialog.following')}</li>
            ) : null}
          </ul>
          {errorKey ? (
            <p role="alert" className="text-destructive m-0 text-sm">
              {t(errorKey)}
            </p>
          ) : null}
        </>
      }
    />
  )
}
