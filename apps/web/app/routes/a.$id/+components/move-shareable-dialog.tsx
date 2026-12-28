import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useT } from '~/hooks/use-t'
import { responseJson } from '~/lib/response-json'
import type { MoveResponse } from '~/routes/api.shareables.$id.move'
import type { MoveAudienceChanges } from '~/lib/move-audience-delta'
import { MoveDialog } from './move-dialog'
import {
  INBOX_VALUE,
  type moveRequestBody,
} from './move-shareable-dialog-state'

interface MoveShareableDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  shareableId: string
  shareableTitle: string
  onReviewVisibility?: () => void
  onMoved?: () => void
}

export function MoveShareableDialog({
  open,
  onOpenChange,
  shareableId,
  shareableTitle,
  onReviewVisibility,
  onMoved,
}: MoveShareableDialogProps) {
  const { t } = useT()
  const navigate = useNavigate()
  const [submitting, setSubmitting] = useState(false)

  const move = async (
    destination: string,
    request: ReturnType<typeof moveRequestBody>,
    changes: MoveAudienceChanges,
  ) => {
    setSubmitting(true)
    try {
      const res = await fetch(
        `/api/shareables/${encodeURIComponent(shareableId)}/move`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        },
      )
      if (!res.ok) {
        toast.error(t('toast.moveFailed'))
        return
      }
      const body = await responseJson<MoveResponse>(res)
      const toHome = destination === INBOX_VALUE
      const name = toHome ? t('move.inbox') : body.containerName
      const reviewAction =
        !toHome && onReviewVisibility
          ? {
              action: {
                label: t('vw.changeVisibility'),
                onClick: onReviewVisibility,
              },
            }
          : undefined
      toast.success(
        t(
          body.audience.kind === 'adopted-project'
            ? 'toast.movedShared'
            : 'toast.moved',
          { name },
        ),
        reviewAction,
      )
      onOpenChange(false)
      if (onMoved) {
        onMoved()
        return
      }
      if (changes.lost.people.some((person) => person.isYou)) {
        navigate('/')
        return
      }
      navigate(`/a/${encodeURIComponent(shareableId)}`, {
        replace: true,
        preventScrollReset: true,
      })
    } catch {
      toast.error(t('toast.moveFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <MoveDialog
      key={shareableId}
      open={open}
      onOpenChange={onOpenChange}
      files={[{ id: shareableId, title: shareableTitle }]}
      pending={submitting}
      pendingLabel={t('move.moving')}
      onMove={(...request) => void move(...request)}
    />
  )
}
