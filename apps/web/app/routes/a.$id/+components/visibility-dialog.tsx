import { responseJson } from '~/lib/response-json'
import type { SaveResponse } from '~/routes/api.shareables.$id.save'
import type { GrantLookupResponse } from '~/routes/api.shareables.$id.grants.lookup'
import { type Dispatch, useLayoutEffect, useReducer, useRef } from 'react'
import { useRevalidator } from 'react-router'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { useT } from '~/hooks/use-t'
import { MAX_GRANT_EMAILS, parseGrantEmails } from '~/lib/grant-emails'
import {
  addDaysToLocalDate,
  clampLocalDateToMaximum,
  localDateEndAsUtc,
  maximumSelectableLocalDate,
  toLocalDateInputValue,
} from '~/lib/link-expiry-date'
import {
  type EditableVisibility,
  type ProjectBaseVisibility,
  type Visibility,
} from '~/lib/shareable-types'
import type { GrantEntry } from '~/modules/sharing'
import { VisibilitySelect } from '~/components/app/visibility-select'
import {
  type VisibilityDialogOwner,
  VisibilityGrantsSection,
} from './visibility-grants-section'
import {
  countRestoredEntries,
  remainingGrantSlotsAfterRestore,
} from '~/components/app/grant-editor-state'
import {
  type VisibilityDialogAction,
  type VisibilityDialogGrantView,
  type VisibilityDialogState,
  createVisibilityDialogState,
  getVisibilityDialogGrantView,
  hasLinkExpiryChanges,
  hasVisibilityDialogChanges,
  visibilityDialogReducer,
} from './visibility-dialog-state'
import {
  LinkVisibilitySection,
  VisibilityDialogActions,
} from './visibility-dialog-sections'

interface VisibilityDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSavingChange?: (saving: boolean) => void
  shareableId: string
  currentVisibility: Visibility
  availableVisibilities: ReadonlyArray<EditableVisibility>
  workspaceHd: string | null
  projectBaseVisibility: ProjectBaseVisibility | null
  owner: VisibilityDialogOwner
  grants: ReadonlyArray<GrantEntry>
  linkSharingAvailable: boolean
  linkExpiresAt: string | null
  linkExpiryDefaultDays: number | null
  linkExpiryMaxDays: number | null
  linkExpired: boolean
  linkSuspended?: boolean
}

export function VisibilityDialog(props: VisibilityDialogProps) {
  return <ScopedVisibilityDialog key={props.shareableId} {...props} />
}

function ScopedVisibilityDialog({
  open,
  onOpenChange,
  onSavingChange,
  shareableId,
  currentVisibility,
  availableVisibilities,
  workspaceHd,
  projectBaseVisibility,
  owner,
  grants: initialGrants,
  linkSharingAvailable,
  linkExpiresAt,
  linkExpiryDefaultDays,
  linkExpiryMaxDays,
  linkExpired,
  linkSuspended = false,
}: VisibilityDialogProps) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const mountedRef = useRef(false)
  useLayoutEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const saveEndpoint = `/api/shareables/${encodeURIComponent(shareableId)}/save`
  const lookupEndpoint = `/api/shareables/${encodeURIComponent(shareableId)}/grants/lookup`
  const {
    currentEditableVisibility,
    minimumLinkExpiryDate,
    maximumLinkExpiryDate,
    defaultLinkExpiryDate,
    initialLinkExpiryDate,
    initialLinkExpiryUnlimited,
  } = linkExpiryDefaults({
    currentVisibility,
    linkExpiresAt,
    linkExpiryMaxDays,
    linkExpiryDefaultDays,
  })
  const [state, dispatch] = useReducer(
    visibilityDialogReducer,
    createVisibilityDialogState(currentEditableVisibility, open, {
      linkExpiryDate: initialLinkExpiryDate,
      linkExpiryUnlimited: initialLinkExpiryUnlimited,
    }),
  )
  if (state.prevOpen !== open) {
    dispatch({
      type: 'sync-open',
      open,
      currentVisibility: currentEditableVisibility,
      linkExpiryDate: initialLinkExpiryDate,
      linkExpiryUnlimited: initialLinkExpiryUnlimited,
    })
  }

  const grantView = getVisibilityDialogGrantView(
    state,
    initialGrants,
    owner.email,
  )
  const savedVisibility = state.savedLinkVisible ? 'link' : currentVisibility
  const linkExpiryChanged = hasLinkExpiryChanges(state, {
    date: initialLinkExpiryDate,
    unlimited: initialLinkExpiryUnlimited,
  })
  const finiteLinkExpiryInvalid =
    state.selected === 'link' &&
    !state.linkExpiryUnlimited &&
    localDateEndAsUtc(state.linkExpiryDate) === null
  const hasPendingChanges = hasVisibilityDialogChanges(
    state,
    grantView,
    savedVisibility,
    linkExpiryChanged,
  )
  const showsGrants = ['private', 'workspace', 'project'].includes(
    state.selected,
  )

  const commitGrantInput = (value = state.grants.input) =>
    commitGrantInputChanges({
      value,
      ownerEmail: owner.email,
      state,
      grantView,
      lookupEndpoint,
      dispatch,
      t,
    })

  const removeGrant = (email: string) => {
    if (state.grants.pendingAdds.some((entry) => entry.email === email)) {
      dispatch({ type: 'remove-pending-grant', email })
      return
    }
    dispatch({ type: 'toggle-grant-removal', email })
  }

  const save = async () => {
    onSavingChange?.(true)
    dispatch({ type: 'set-saving', saving: true })
    try {
      const res = await fetch(saveEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(state.selected !== savedVisibility
            ? { visibility: state.selected }
            : {}),
          ...(linkExpiryChanged
            ? {
                link_expires_at: state.linkExpiryUnlimited
                  ? null
                  : localDateEndAsUtc(state.linkExpiryDate),
              }
            : {}),
          ...(grantView.pendingAddEmails.length > 0
            ? { addEmails: grantView.pendingAddEmails }
            : {}),
          ...(state.grants.pendingRemoves.size > 0
            ? { removeEmails: Array.from(state.grants.pendingRemoves) }
            : {}),
        }),
      })
      if (res.status === 401) {
        if (mountedRef.current) toast.error(t('reauth.body'))
        return
      }
      if (!res.ok) {
        const message = await readSaveError(res, t)
        if (mountedRef.current) toast.error(message)
        return
      }

      const body = await responseJson<SaveResponse>(res)
      const committedLinkExpiryDate = toLocalDateInputValue(
        body.link_expires_at,
      )
      if (mountedRef.current) {
        dispatch({
          type: 'save-succeeded',
          visibility: body.visibility,
          linkExpiryDate: committedLinkExpiryDate ?? defaultLinkExpiryDate,
          linkExpiryUnlimited: body.link_expires_at === null,
        })
      }
      await revalidator.revalidate()
      if (!mountedRef.current) return
      dispatch({ type: 'revalidation-succeeded' })
      toast.success(t('visibilityDialog.success'))
      if (body.visibility !== 'link') onOpenChange(false)
    } catch (err) {
      if (mountedRef.current) {
        toast.error(
          err instanceof Error
            ? err.message
            : t('visibilityDialog.error.storageFailed'),
        )
      }
    } finally {
      onSavingChange?.(false)
      if (mountedRef.current) dispatch({ type: 'set-saving', saving: false })
    }
  }

  const handleSave = () => {
    if (!hasPendingChanges) {
      onOpenChange(false)
      return
    }
    if (finiteLinkExpiryInvalid) return
    void save()
  }

  const primaryLabelKey = hasPendingChanges
    ? 'visibilityDialog.save'
    : 'visibilityDialog.close'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-modal="true">
        <DialogHeader>
          <DialogTitle>{t('visibilityDialog.title')}</DialogTitle>
          <DialogDescription className="sr-only">
            {t('upload.visibility.label')}
          </DialogDescription>
        </DialogHeader>

        <VisibilitySelect
          selected={state.selected}
          availableVisibilities={availableVisibilities}
          label={(v) => t(`upload.visibility.${v}`)}
          description={(v) =>
            t(`upload.visibility.${v}.sub`, { hd: workspaceHd ?? '—' })
          }
          disabled={state.grants.saving}
          onSelect={(value) => dispatch({ type: 'select', value })}
        />
        {showsGrants ? (
          <VisibilityGrantsSection
            shareableId={shareableId}
            selected={state.selected}
            workspaceHd={workspaceHd}
            owner={owner}
            grantInput={state.grants.input}
            saving={state.grants.saving}
            grantLimitReached={grantView.limitReached}
            activeGrantCount={grantView.activeCount}
            visibleGrants={grantView.visibleEntries}
            pendingAddEmails={grantView.pendingAddEmails}
            pendingRemoves={state.grants.pendingRemoves}
            onGrantInputChange={(value) =>
              dispatch({ type: 'set-grant-input', value })
            }
            onCommitGrantInput={(value) => void commitGrantInput(value)}
            onRemoveGrant={removeGrant}
          />
        ) : null}
        {state.selected === 'workspace' && workspaceHd ? (
          <p className="text-muted-foreground">
            {t('visibilityDialog.grants.note.workspace', {
              hd: workspaceHd,
              count: grantView.activeCount,
            })}
          </p>
        ) : null}
        {state.selected === 'project' ? (
          <p className="text-muted-foreground">
            {t(
              projectBaseVisibility === 'workspace'
                ? 'visibilityDialog.grants.note.projectWorkspace'
                : 'visibilityDialog.grants.note.projectPrivate',
            )}
          </p>
        ) : null}
        {state.selected === 'link' ? (
          <LinkVisibilitySection
            shareableId={shareableId}
            available={linkSharingAvailable}
            expired={linkExpired}
            suspended={linkSuspended}
            saving={state.grants.saving}
            expiryDate={state.linkExpiryDate}
            expiryInvalid={finiteLinkExpiryInvalid}
            minimumDate={minimumLinkExpiryDate}
            maximumDate={maximumLinkExpiryDate}
            unlimited={state.linkExpiryUnlimited}
            showUnlimited={linkExpiryMaxDays === null}
            onExpiryDateChange={(value) =>
              dispatch({ type: 'set-link-expiry-date', value })
            }
            onUnlimitedChange={(value) =>
              dispatch({ type: 'set-link-expiry-unlimited', value })
            }
            onRepublish={() => {
              if (defaultLinkExpiryDate) {
                dispatch({
                  type: 'set-link-expiry-date',
                  value: defaultLinkExpiryDate,
                })
              } else {
                dispatch({ type: 'set-link-expiry-unlimited', value: true })
              }
            }}
            showActions={currentVisibility === 'link' || state.savedLinkVisible}
          />
        ) : null}

        <VisibilityDialogActions
          hasPendingChanges={hasPendingChanges}
          saving={state.grants.saving}
          saveDisabled={
            state.selected === 'link' &&
            (!linkSharingAvailable || finiteLinkExpiryInvalid)
          }
          onCancel={() => onOpenChange(false)}
          onSave={handleSave}
          cancelLabel={t('visibilityDialog.cancel')}
          primaryLabel={t(primaryLabelKey)}
          savingLabel={t('visibilityDialog.saving')}
        />
      </DialogContent>
    </Dialog>
  )
}

async function commitGrantInputChanges({
  value,
  ownerEmail,
  state,
  grantView,
  lookupEndpoint,
  dispatch,
  t,
}: {
  value: string
  ownerEmail: string | null
  state: VisibilityDialogState
  grantView: VisibilityDialogGrantView
  lookupEndpoint: string
  dispatch: Dispatch<VisibilityDialogAction>
  t: ReturnType<typeof useT>['t']
}) {
  const emails = parseGrantEmails(value, ownerEmail)
  dispatch({ type: 'clear-grant-input' })
  if (emails.length === 0) return

  const restoredGrantCount = countRestoredEntries(
    emails,
    state.grants.pendingRemoves,
    grantView.initialEntries,
  )
  dispatch({ type: 'restore-grants', emails })
  const targets = emails.filter(
    (email) =>
      !grantView.initialEntries.some((entry) => entry.email === email) &&
      !state.grants.pendingAdds.some((entry) => entry.email === email),
  )
  if (targets.length === 0) return
  const remainingSlots = remainingGrantSlotsAfterRestore(
    grantView.activeCount,
    restoredGrantCount,
  )
  const limitedTargets = targets.slice(0, remainingSlots)
  if (limitedTargets.length < targets.length) {
    toast.error(
      t('visibilityDialog.grants.limitReached', {
        limit: MAX_GRANT_EMAILS,
      }),
    )
  }
  if (limitedTargets.length === 0) return
  dispatch({ type: 'add-pending-grants', emails: limitedTargets })
  try {
    const res = await fetch(lookupEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emails: limitedTargets }),
    })
    if (!res.ok) return
    const body = await responseJson<GrantLookupResponse>(res)
    dispatch({ type: 'resolve-pending-grants', entries: body.entries })
  } catch {
    // lookup 失敗時は entry をそのまま残す (user:null fallback)
  }
}

async function readSaveError(
  res: Response,
  t: ReturnType<typeof useT>['t'],
): Promise<string> {
  try {
    const body = (await res.json()) as {
      error?:
        | {
            code?: string
            message?: string
            details?: { limit?: number; retryAfterSeconds?: number }
          }
        | string
    }
    if (typeof body.error === 'string') return body.error
    const fallback =
      body.error?.message ?? t('visibilityDialog.error.storageFailed')
    const code = body.error?.code
    if (code === undefined) return fallback
    switch (code) {
      case 'commit-failed':
        return t('visibilityDialog.error.storageFailed')
      case 'workspace-unavailable':
        return t('visibilityDialog.error.workspaceUnavailable')
      case 'too-many-grants':
        return t('visibilityDialog.grants.limitReached', {
          limit: MAX_GRANT_EMAILS,
        })
      case 'link-sharing-disabled':
        return t('visibilityDialog.link.unavailable')
      case 'link-publish-rate-limited':
        return t('visibilityDialog.link.rateLimited', {
          limit: body.error?.details?.limit ?? 0,
          hours: Math.max(
            1,
            Math.ceil((body.error?.details?.retryAfterSeconds ?? 0) / 3600),
          ),
        })
      case 'link-expiry-invalid':
        return t('visibilityDialog.link.expiryInvalid')
      default:
        return fallback
    }
  } catch {
    return t('visibilityDialog.error.storageFailed')
  }
}

function linkExpiryDefaults({
  currentVisibility,
  linkExpiresAt,
  linkExpiryMaxDays,
  linkExpiryDefaultDays,
}: Pick<
  VisibilityDialogProps,
  | 'currentVisibility'
  | 'linkExpiresAt'
  | 'linkExpiryMaxDays'
  | 'linkExpiryDefaultDays'
>) {
  const currentEditableVisibility = currentVisibility
  const currentLinkExpiryDate = toLocalDateInputValue(linkExpiresAt)
  const minimumLinkExpiryDate = addDaysToLocalDate(0)
  const maximumLinkExpiryDate =
    linkExpiryMaxDays === null
      ? undefined
      : maximumSelectableLocalDate(linkExpiryMaxDays)
  const requestedDefaultLinkExpiryDate = linkExpiryDefaultDays
    ? addDaysToLocalDate(linkExpiryDefaultDays)
    : null
  const defaultLinkExpiryDate = clampLocalDateToMaximum(
    requestedDefaultLinkExpiryDate,
    maximumLinkExpiryDate,
  )
  const initialLinkExpiryDate = currentLinkExpiryDate ?? defaultLinkExpiryDate
  const initialLinkExpiryUnlimited =
    currentEditableVisibility === 'link'
      ? currentLinkExpiryDate === null
      : linkExpiryDefaultDays === null
  return {
    currentEditableVisibility,
    minimumLinkExpiryDate,
    maximumLinkExpiryDate,
    defaultLinkExpiryDate,
    initialLinkExpiryDate,
    initialLinkExpiryUnlimited,
  }
}
