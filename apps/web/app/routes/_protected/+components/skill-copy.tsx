import { CopySimpleIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { useT } from '~/hooks/use-t'
import { copySkillForMe, type SkillCopyFailure } from '~/lib/skill-default'
import type { SkillPageOrigin } from '~/services/skill/skill-page.server'
import { ConfirmActionDialog } from '../settings/+components/confirm-action-dialog'
import { skillLinkClassName } from './skill-catalog'

const COPY_BUTTON_ID = 'skill-copy'

export function SkillCopyAction({
  skillId,
  title,
  name,
  version,
}: {
  skillId: string
  title: string
  name: string
  version: number
}) {
  const { t } = useT()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<SkillCopyFailure | null>(null)
  async function copy() {
    setSaving(true)
    setFailure(null)
    try {
      const result = await copySkillForMe(skillId)
      if (!result.ok) {
        setFailure(result)
        return
      }
      toast.success(
        t(
          result.copy.created
            ? 'skills.detail.copy.done'
            : 'skills.detail.copy.already',
          { name: title },
        ),
      )
      setOpen(false)
      await navigate(`/skills/${result.copy.id}`)
    } finally {
      setSaving(false)
    }
  }
  return (
    <ConfirmActionDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setFailure(null)
      }}
      onConfirm={() => {
        void copy()
      }}
      awaitResult
      returnFocusId={COPY_BUTTON_ID}
      trigger={
        <Button id={COPY_BUTTON_ID} type="button" variant="outline" size="sm">
          <CopySimpleIcon weight="bold" aria-hidden="true" />
          {t('skills.detail.copy.button')}
        </Button>
      }
      title={t('skills.detail.copy.dialog.title', { name: title })}
      description={t('skills.detail.copy.dialog.private')}
      action={failure?.taken ? null : t('skills.detail.copy.dialog.action')}
      dismissLabel={failure?.taken ? t('common.close') : undefined}
      pending={saving}
      pendingLabel={t('skills.detail.copy.dialog.pending')}
      result={
        <>
          <ul className="text-muted-foreground m-0 flex list-disc flex-col gap-[var(--spacing-1)] pl-[var(--spacing-5)] text-sm">
            <li>
              {t('skills.detail.copy.dialog.files', { n: String(version) })}
            </li>
            <li>{t('skills.detail.copy.dialog.noUpdates', { name: title })}</li>
            <li>{t('skills.detail.copy.dialog.default')}</li>
          </ul>
          {failure ? (
            <div role="alert" className="flex flex-col gap-1">
              <p className="text-destructive m-0 text-sm">
                {t(failure.errorKey, { name })}
              </p>
              {failure.taken ? (
                <Link
                  to={`/skills/${failure.taken.id}`}
                  className={`${skillLinkClassName} text-sm`}
                >
                  {t('skills.detail.copy.error.openTaken', {
                    name: failure.taken.name,
                  })}
                </Link>
              ) : null}
            </div>
          ) : null}
        </>
      }
    />
  )
}

export function SkillOrigin({ origin }: { origin: SkillPageOrigin }) {
  const { t } = useT()
  const [before, after] = t('skills.detail.copiedFrom', {
    name: '{name}',
    n: String(origin.number),
  }).split('{name}')
  return (
    <span>
      {before}
      {origin.id ? (
        <Link
          to={`/skills/${origin.id}`}
          viewTransition
          className={skillLinkClassName}
        >
          {origin.name}
        </Link>
      ) : (
        origin.name
      )}
      {after}
    </span>
  )
}
