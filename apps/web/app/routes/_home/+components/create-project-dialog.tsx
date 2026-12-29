import type { ReactNode } from 'react'
import { useNavigation } from 'react-router'
import {
  ProjectForm,
  type ProjectFormActionResult,
} from '~/components/app/project-form'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@artifactshare/ui/dialog'
import { useT } from '~/hooks/use-t'

export function CreateProjectDialog({
  open,
  onOpenChange,
  workspaceName,
  actionResult,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceName: string
  actionResult: ProjectFormActionResult | null
  children: ReactNode
}) {
  const { t } = useT()
  const navigation = useNavigation()
  const saving =
    navigation.state !== 'idle' &&
    navigation.formData?.get('intent') === 'create-project'
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !saving) onOpenChange(next)
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        closeLabel={t('common.close')}
        className="sm:max-w-md"
        closeDisabled={saving}
      >
        <DialogHeader>
          <DialogTitle>{t('project.createTitle')}</DialogTitle>
          <DialogDescription>
            {t('project.createDescription', { workspaceName })}
          </DialogDescription>
        </DialogHeader>
        <ProjectForm
          actionResult={actionResult}
          saving={saving}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}
