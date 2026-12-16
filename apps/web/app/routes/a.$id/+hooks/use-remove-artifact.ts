import { useNavigate, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { useT } from '~/hooks/use-t'

export function useRemoveArtifact(artifactId: string) {
  const { t } = useT()
  const navigate = useNavigate()
  const revalidator = useRevalidator()

  return async () => {
    const res = await fetch(`/api/shareables/${artifactId}`, {
      method: 'DELETE',
    }).catch(() => null)
    if (!res?.ok) {
      toast.error(t('toast.removeFailed'))
      return
    }
    toast(t('toast.removed'))
    void revalidator.revalidate()
    void navigate('/')
  }
}
