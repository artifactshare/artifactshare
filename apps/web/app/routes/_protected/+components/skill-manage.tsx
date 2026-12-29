import { DotsThreeIcon } from '@phosphor-icons/react'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@artifactshare/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import { useT } from '~/hooks/use-t'
import { deleteSkill } from '~/lib/skill-default'
import type { Visibility } from '~/lib/shareable-types'
import type { SkillAudience } from '~/services/skill/skill-catalog.server'
import type { SkillPageOwnerSettings } from '~/services/skill/skill-page.server'
import { RenameDialog } from '../../_home/+components/file-row-dialogs'
import { VisibilityDialog } from '../../a.$id/+components/visibility-dialog'
import { ConfirmActionDialog } from '../settings/+components/confirm-action-dialog'
import { SkillAudienceLabel } from './skill-catalog'

const MENU_BUTTON_ID = 'skill-manage-menu'
const AUDIENCE_BUTTON_ID = 'skill-audience-change'

type ManageDialog = 'rename' | 'delete' | null

export function SkillManageMenu({
  skillId,
  name,
  title,
  rename,
  canDelete,
}: {
  skillId: string
  name: string
  title: string
  rename: SkillPageOwnerSettings['stored'] | null
  canDelete: boolean
}) {
  const { t } = useT()
  const navigate = useNavigate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [dialog, setDialog] = useState<ManageDialog>(null)
  const [deleting, setDeleting] = useState(false)
  if (!rename && !canDelete) return null

  async function remove() {
    setDeleting(true)
    const deleted = await deleteSkill(skillId)
    setDeleting(false)
    if (!deleted) {
      toast.error(t('skills.detail.delete.failed'))
      return
    }
    setDialog(null)
    toast.success(t('skills.detail.delete.done', { name: title }))
    await navigate('/skills')
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            id={MENU_BUTTON_ID}
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={t('skills.detail.manage')}
          >
            <DotsThreeIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {rename ? (
            <DropdownMenuItem onSelect={() => setDialog('rename')}>
              {t('menu.rename')}
            </DropdownMenuItem>
          ) : null}
          {rename && canDelete ? <DropdownMenuSeparator /> : null}
          {canDelete ? (
            <DropdownMenuItem
              onSelect={() => setDialog('delete')}
              className="text-destructive focus:text-destructive"
            >
              {t('skills.detail.delete.menu')}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === 'rename' && rename ? (
        <RenameDialog
          file={{ id: skillId, fileName: name, ...rename }}
          labels={{
            input: 'skills.detail.rename.label',
            hint: 'skills.detail.rename.hint',
          }}
          opener={triggerRef.current}
          onClose={() => setDialog(null)}
        />
      ) : null}
      <ConfirmActionDialog
        open={dialog === 'delete'}
        onOpenChange={(open) => setDialog(open ? 'delete' : null)}
        onConfirm={() => {
          void remove()
        }}
        awaitResult
        destructive
        returnFocusId={MENU_BUTTON_ID}
        title={t('skills.detail.delete.title', { name: title })}
        description={t('skills.detail.delete.body')}
        action={t('skills.detail.delete.action')}
        pending={deleting}
        pendingLabel={t('skills.detail.delete.pending')}
      />
    </>
  )
}

export function SkillAudienceControl({
  skillId,
  audience,
  visibility,
  settings,
}: {
  skillId: string
  audience: SkillAudience
  visibility: Visibility
  settings: SkillPageOwnerSettings | null
}) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  if (!settings) return <SkillAudienceLabel audience={audience} />
  return (
    <div className="flex min-h-7 min-w-0 items-center justify-between gap-2">
      <SkillAudienceLabel audience={audience} />
      <Button
        id={AUDIENCE_BUTTON_ID}
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted-foreground shrink-0"
        aria-label={t('skills.detail.audience.change')}
        onClick={() => setOpen(true)}
      >
        {t('skills.detail.audience.changeShort')}
      </Button>
      <VisibilityDialog
        title={t('skills.detail.audience.change')}
        open={open}
        onOpenChange={setOpen}
        shareableId={skillId}
        currentVisibility={visibility}
        availableVisibilities={settings.availableVisibilities}
        workspaceHd={settings.workspaceHd}
        projectBaseVisibility={settings.projectBaseVisibility}
        owner={settings.owner}
        grants={settings.grants}
        linkSharingAvailable={false}
        linkExpiresAt={null}
        linkExpiryDefaultDays={null}
        linkExpiryMaxDays={null}
        linkExpired={false}
      />
    </div>
  )
}
