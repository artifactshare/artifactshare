import type { FormError } from '@conform-to/react/future'
import {
  type Dispatch,
  type RefObject,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- a failed save renders its reason before focus moves to the field or Save, so it is read with it
import { flushSync } from 'react-dom'
import { useRevalidator } from 'react-router'
import { toast } from 'sonner'
import {
  countRestoredEntries,
  remainingGrantSlotsAfterRestore,
} from '~/components/app/grant-editor-state'
import { SlackOptOutField } from '~/components/app/slack-opt-out-field'
import { VisibilitySelect } from '~/components/app/visibility-select'
import { FormProblem } from '~/components/form/form-problem'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { Locale, TKey } from '~/i18n/messages'
import { useForm } from '~/lib/forms'
import { MAX_GRANT_EMAILS, parseGrantEmails } from '~/lib/grant-emails'
import type { RequestFailure } from '~/lib/json-request'
import {
  defaultLinkExpiryDate as policyDefaultLinkExpiryDate,
  formatLocalDate,
  linkExpiryBounds,
  localDaysUntil,
  resolveLinkExpiryDate,
  toLocalDateInputValue,
} from '~/lib/link-expiry-date'
import { responseJson } from '~/lib/response-json'
import {
  type EditableVisibility,
  type ProjectBaseVisibility,
  type Visibility,
} from '~/lib/shareable-types'
import type { GrantEntry } from '~/modules/sharing'
import type { GrantLookupResponse } from '~/routes/api.shareables.$id.grants.lookup'
import type { SaveResponse } from '~/routes/api.shareables.$id.save'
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
  LinkCopyActions,
  LinkExpiryFields,
  LinkVisibilityNotes,
  VisibilityDialogActions,
} from './visibility-dialog-sections'
import {
  type VisibilityDialogOwner,
  VisibilityGrantsSection,
} from './visibility-grants-section'
import {
  linkExpiryFormSchema,
  type SaveProblem,
  saveFailure,
  saveVisibility,
  visibilityChanges,
} from './visibility-save-request'

interface VisibilityDialogProps {
  title?: string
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
  ownerControls?: boolean
  firstShareSlackChannel?: string | null
}

export function VisibilityDialog(props: VisibilityDialogProps) {
  return <ScopedVisibilityDialog key={props.shareableId} {...props} />
}

type LinkExpiry = ReturnType<typeof linkExpiryDefaults>

const SUGGESTED_EXPIRY_DAYS = 30

function useSaveFeedback() {
  const focus = useProblemFocus()
  const [problem, setProblem] = useState<SaveProblem | null>(null)
  return {
    problem,
    focus,
    clear() {
      setProblem(null)
      focus.clear()
    },
    show: setProblem,
  }
}

type SaveFeedback = ReturnType<typeof useSaveFeedback>

function ScopedVisibilityDialog({
  title,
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
  ownerControls = true,
  firstShareSlackChannel = null,
}: VisibilityDialogProps) {
  const { t } = useT()
  const contentRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const dateRef = useRef<HTMLInputElement>(null)
  const feedback = useSaveFeedback()
  const lookupEndpoint = `/api/shareables/${encodeURIComponent(shareableId)}/grants/lookup`
  const expiry = linkExpiryDefaults({
    currentVisibility,
    linkExpiresAt,
    linkExpiryMaxDays,
    linkExpiryDefaultDays,
    linkSharingAvailable,
  })
  const [state, dispatch] = useReducer(
    visibilityDialogReducer,
    createVisibilityDialogState(currentVisibility, open, expiry.start),
  )
  if (state.prevOpen !== open) {
    dispatch({ type: 'sync-open', open, currentVisibility, ...expiry.start })
  }
  const edit = (action: VisibilityDialogAction) => {
    feedback.clear()
    dispatch(action)
  }

  const grantView = getVisibilityDialogGrantView(
    state,
    initialGrants,
    owner.email,
  )
  const saving = state.grants.saving
  const linkSelected = state.selected === 'link'

  const commitGrantInput = (value = state.grants.input) => {
    feedback.clear()
    return commitGrantInputChanges({
      value,
      ownerEmail: owner.email,
      state,
      grantView,
      lookupEndpoint,
      dispatch,
      onLimit: (text) => feedback.focus.say(text),
      t,
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !saving) onOpenChange(next)
      }}
    >
      <DialogContent
        closeLabel={t('common.close')}
        ref={contentRef}
        aria-modal="true"
        closeDisabled={saving}
        onMouseDown={(event) => {
          if (saving) event.preventDefault()
        }}
        onOpenAutoFocus={() => {
          const focused = document.activeElement
          openerRef.current = focused instanceof HTMLElement ? focused : null
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current
          if (!opener?.isConnected) return
          event.preventDefault()
          opener.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{title ?? t('visibilityDialog.title')}</DialogTitle>
          <DialogDescription className="sr-only">
            {t('upload.visibility.label')}
          </DialogDescription>
        </DialogHeader>

        <VisibilitySelect
          selected={state.selected}
          availableVisibilities={availableVisibilities}
          label={(v) => t(`upload.visibility.${v}`)}
          description={(v) =>
            v === 'project' && projectBaseVisibility
              ? t(`visibilityDialog.project.sub.${projectBaseVisibility}`)
              : t(`upload.visibility.${v}.sub`, { hd: workspaceHd ?? '—' })
          }
          unavailable={(v) =>
            v === 'link' && !linkSharingAvailable
              ? t('visibilityDialog.link.unavailable')
              : undefined
          }
          disabled={saving}
          onSelect={(value) => edit({ type: 'select', value })}
        />
        {ownerControls && !linkSelected ? (
          <VisibilityGrantsSection
            shareableId={shareableId}
            selected={state.selected}
            workspaceHd={workspaceHd}
            owner={owner}
            grantInput={state.grants.input}
            saving={saving}
            grantLimitReached={grantView.limitReached}
            activeGrantCount={grantView.activeCount}
            visibleGrants={grantView.visibleEntries}
            pendingAddEmails={grantView.pendingAddEmails}
            pendingRemoves={state.grants.pendingRemoves}
            onGrantInputChange={(value) =>
              edit({ type: 'set-grant-input', value })
            }
            onCommitGrantInput={(value) => void commitGrantInput(value)}
            onRemoveGrant={(email) =>
              edit({
                type: state.grants.pendingAdds.some(
                  (entry) => entry.email === email,
                )
                  ? 'remove-pending-grant'
                  : 'toggle-grant-removal',
                email,
              })
            }
          />
        ) : null}
        <AudienceNote
          selected={state.selected}
          workspaceHd={workspaceHd}
          projectBaseVisibility={projectBaseVisibility}
          grantCount={ownerControls ? grantView.activeCount : null}
        />
        {linkSelected ? (
          <LinkVisibilityNotes
            available={linkSharingAvailable}
            expired={linkExpired}
            suspended={linkSuspended}
            saving={saving}
            onRepublish={() => {
              flushSync(() =>
                edit({
                  type: 'set-link-expiry-date',
                  value: expiry.suggestedDate,
                }),
              )
              dateRef.current?.focus()
            }}
          />
        ) : null}
        <VisibilityForm
          shareableId={shareableId}
          state={state}
          dispatch={dispatch}
          edit={edit}
          grantView={grantView}
          savedVisibility={state.savedLinkVisible ? 'link' : currentVisibility}
          expiry={expiry}
          maxDays={linkExpiryMaxDays}
          available={linkSharingAvailable}
          slackChannel={
            state.selected === 'private' || state.savedLinkVisible
              ? null
              : firstShareSlackChannel
          }
          showsLink={currentVisibility === 'link' || state.savedLinkVisible}
          feedback={feedback}
          contentRef={contentRef}
          dateRef={dateRef}
          onOpenChange={onOpenChange}
          onSavingChange={onSavingChange}
        />
      </DialogContent>
    </Dialog>
  )
}

function VisibilityForm({
  shareableId,
  state,
  dispatch,
  edit,
  grantView,
  savedVisibility,
  expiry,
  maxDays,
  available,
  slackChannel,
  showsLink,
  feedback,
  contentRef,
  dateRef,
  onOpenChange,
  onSavingChange,
}: {
  shareableId: string
  state: VisibilityDialogState
  dispatch: Dispatch<VisibilityDialogAction>
  edit: Dispatch<VisibilityDialogAction>
  grantView: VisibilityDialogGrantView
  savedVisibility: Visibility
  expiry: LinkExpiry
  maxDays: number | null
  available: boolean
  slackChannel: string | null
  showsLink: boolean
  feedback: SaveFeedback
  contentRef: RefObject<HTMLDivElement | null>
  dateRef: RefObject<HTMLInputElement | null>
  onOpenChange: (open: boolean) => void
  onSavingChange?: (saving: boolean) => void
}) {
  const { t, locale } = useT()
  const revalidator = useRevalidator()
  const mountedRef = useRef(false)
  useLayoutEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const formId = `${useId()}-visibility`
  const problemId = `${formId}-problem`
  const savedToastRef = useRef<string | number | null>(null)
  const unlimitedRef = useRef<HTMLButtonElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  const submission = useClientSubmitLock<'save'>()
  const [slackMuted, setSlackMuted] = useState(false)
  const linkExpiryChanged = hasLinkExpiryChanges(state, expiry.stored)
  const hasPendingChanges = hasVisibilityDialogChanges(
    state,
    grantView,
    savedVisibility,
    linkExpiryChanged,
  )
  const range = linkExpiryRange(expiry, locale)
  const { form, fields, intent } = useForm(
    linkExpiryFormSchema({
      checked: available && linkExpiryChanged && !state.linkExpiryUnlimited,
      maxDays,
    }),
    {
      id: formId,
      defaultValue: { expiresOn: expiry.start.linkExpiryDate ?? '' },
      shouldValidate: 'onSubmit',
      shouldRevalidate: 'onInput',
      onInput: feedback.focus.clear,
      onError({ error, intent: submitted }) {
        const [key] = error.fieldErrors.expiresOn ?? []
        if (key && submitted?.type === 'submit')
          feedback.focus.show(dateRef.current, t(key, range))
      },
      onSubmit(event, { update }) {
        event.preventDefault()
        if (!hasPendingChanges) return onOpenChange(false)
        if (!submission.acquire('save')) return
        if (savedToastRef.current !== null) toast.dismiss(savedToastRef.current)
        feedback.clear()
        update({ error: null })
        onSavingChange?.(true)
        dispatch({ type: 'set-saving', saving: true })
        const changes = visibilityChanges({
          state,
          savedVisibility,
          linkExpiryChanged: available && linkExpiryChanged,
          pendingAddEmails: grantView.pendingAddEmails,
          maxDays,
          slackMuted: slackChannel !== null && slackMuted,
        })
        void saveVisibility(shareableId, changes).then(async (reply) => {
          if (reply.kind === 'saved') await settleSaved(reply.body)
          else if (mountedRef.current) explain(reply.failure, update)
          submission.release()
          onSavingChange?.(false)
          if (mountedRef.current)
            dispatch({ type: 'set-saving', saving: false })
        })
      },
    },
  )

  const settleSaved = async (body: SaveResponse) => {
    if (mountedRef.current) {
      dispatch({
        type: 'save-succeeded',
        visibility: body.visibility,
        linkExpiryDate:
          toLocalDateInputValue(body.link_expires_at) ?? expiry.defaultDate,
        linkExpiryUnlimited: body.link_expires_at === null,
      })
    }
    await Promise.resolve()
      .then(() => revalidator.revalidate())
      .catch(() => {})
    if (!mountedRef.current) return
    dispatch({ type: 'revalidation-succeeded' })
    savedToastRef.current = toast.success(t('visibilityDialog.success'))
    if (body.visibility !== 'link') return onOpenChange(false)
    if (!contentRef.current?.contains(document.activeElement))
      saveRef.current?.focus()
  }

  const explain = (
    failure: RequestFailure,
    update: (result: { error: Partial<FormError<TKey[]>> }) => void,
  ) => {
    dispatch({ type: 'set-saving', saving: false })
    const reason = saveFailure(failure)
    if ('expiry' in reason) {
      void Promise.resolve()
        .then(() => revalidator.revalidate())
        .catch(() => {})
      const error = {
        fieldErrors: { [fields.expiresOn.name]: [reason.expiry] },
      }
      flushSync(() => update({ error }))
      const target = state.linkExpiryUnlimited
        ? unlimitedRef.current
        : dateRef.current
      return feedback.focus.show(target, t(reason.expiry, range))
    }
    flushSync(() => feedback.show(reason.problem))
    feedback.focus.show(
      saveRef.current,
      t(reason.problem.key, reason.problem.vars),
    )
  }

  const linkSelected = state.selected === 'link'
  const { problem } = feedback
  return (
    <>
      <form className="contents" {...submission.formProps(form.props)}>
        {linkSelected ? (
          <LinkExpiryFields
            field={fields.expiresOn}
            inputRef={dateRef}
            unlimitedRef={unlimitedRef}
            available={available}
            saving={state.grants.saving}
            date={state.linkExpiryDate}
            minimumDate={expiry.minimumDate}
            maximumDate={expiry.maximumDate ?? undefined}
            unlimited={state.linkExpiryUnlimited}
            showUnlimited={maxDays === null}
            {...linkExpiryFieldCopy({
              state,
              expiry,
              maxDays,
              locale,
              t,
              error: fields.expiresOn.errors?.[0],
            })}
            onDateChange={(value) =>
              edit({ type: 'set-link-expiry-date', value })
            }
            onUnlimitedChange={(value) => {
              flushSync(() =>
                edit({
                  type: 'set-link-expiry-unlimited',
                  value,
                  suggestedDate: expiry.suggestedDate,
                }),
              )
              if (fields.expiresOn.errors)
                intent.validate(fields.expiresOn.name)
            }}
          />
        ) : null}
      </form>
      <SlackOptOutField
        channel={slackChannel}
        notice="slackNotify.share"
        checked={slackMuted}
        locked={state.grants.saving}
        onCheckedChange={setSlackMuted}
      />
      {linkSelected && showsLink ? (
        <LinkCopyActions shareableId={shareableId} />
      ) : null}
      {problem ? (
        <FormProblem id={problemId}>{t(problem.key, problem.vars)}</FormProblem>
      ) : null}
      <p role="status" className="sr-only">
        {feedback.focus.announcement}
      </p>
      <VisibilityDialogActions
        formId={formId}
        saveRef={saveRef}
        hasPendingChanges={hasPendingChanges}
        saving={state.grants.saving}
        problemId={problem ? problemId : undefined}
        onCancel={() => onOpenChange(false)}
      />
    </>
  )
}

function linkExpiryRange(expiry: LinkExpiry, locale: Locale) {
  return {
    min: formatLocalDate(expiry.minimumDate, locale),
    max: expiry.maximumDate ? formatLocalDate(expiry.maximumDate, locale) : '',
  }
}

function AudienceNote({
  selected,
  workspaceHd,
  projectBaseVisibility,
  grantCount,
}: {
  selected: EditableVisibility
  workspaceHd: string | null
  projectBaseVisibility: ProjectBaseVisibility | null
  grantCount: number | null
}) {
  const { t } = useT()
  if (grantCount === null)
    return (
      <div className="flex flex-col gap-2 text-pretty">
        <p>
          {t(
            selected === 'workspace'
              ? 'visibilityDialog.projectAudience.workspace'
              : projectBaseVisibility === 'workspace'
                ? 'visibilityDialog.projectAudience.projectWorkspace'
                : 'visibilityDialog.projectAudience.projectPrivate',
          )}
        </p>
        <p className="text-muted-foreground">
          {t('visibilityDialog.projectAudience.ownerOnly')}
        </p>
      </div>
    )
  if (selected === 'workspace' && workspaceHd)
    return (
      <p className="text-muted-foreground">
        {t('visibilityDialog.grants.note.workspace', {
          hd: workspaceHd,
          count: grantCount,
        })}
      </p>
    )
  if (selected !== 'project') return null
  return (
    <p className="text-muted-foreground">
      {t(
        projectBaseVisibility === 'workspace'
          ? 'visibilityDialog.grants.note.projectWorkspace'
          : 'visibilityDialog.grants.note.projectPrivate',
      )}
    </p>
  )
}

function linkExpiryFieldCopy({
  state,
  expiry,
  maxDays,
  locale,
  t,
  error,
}: {
  state: VisibilityDialogState
  expiry: LinkExpiry
  maxDays: number | null
  locale: Locale
  t: ReturnType<typeof useT>['t']
  error: TKey | undefined
}) {
  return {
    notice:
      expiry.stored.unlimited && maxDays !== null
        ? t('visibilityDialog.link.expiryNowRequired')
        : undefined,
    hint:
      error && error !== 'visibilityDialog.link.expiryInvalid'
        ? undefined
        : linkExpiryHint({ state, expiry, maxDays, locale, t }),
    error: error ? t(error, linkExpiryRange(expiry, locale)) : undefined,
  }
}

function linkExpiryHint({
  state,
  expiry,
  maxDays,
  locale,
  t,
}: {
  state: VisibilityDialogState
  expiry: LinkExpiry
  maxDays: number | null
  locale: Locale
  t: ReturnType<typeof useT>['t']
}): string | undefined {
  if (state.linkExpiryUnlimited) return undefined
  const date = state.linkExpiryDate
  const days =
    date && resolveLinkExpiryDate(date, maxDays).kind === 'ok'
      ? localDaysUntil(date)
      : null
  const relative =
    days !== null
      ? t('visibilityDialog.link.expiresIn', {
          relative: new Intl.RelativeTimeFormat(locale, {
            numeric: 'auto',
          }).format(days, 'day'),
        })
      : null
  const maximum =
    expiry.maximumDate && maxDays !== null
      ? t('visibilityDialog.link.expiryMax', {
          date: formatLocalDate(expiry.maximumDate, locale),
          days: maxDays,
        })
      : null
  return (
    [relative, maximum].filter(Boolean).join(locale === 'ja' ? '' : ' ') ||
    undefined
  )
}

async function commitGrantInputChanges({
  value,
  ownerEmail,
  state,
  grantView,
  lookupEndpoint,
  dispatch,
  onLimit,
  t,
}: {
  value: string
  ownerEmail: string | null
  state: VisibilityDialogState
  grantView: VisibilityDialogGrantView
  lookupEndpoint: string
  dispatch: Dispatch<VisibilityDialogAction>
  onLimit: (text: string) => void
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
  if (limitedTargets.length < targets.length)
    onLimit(
      t('visibilityDialog.grants.limitReached', { limit: MAX_GRANT_EMAILS }),
    )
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

function linkExpiryDefaults({
  currentVisibility,
  linkExpiresAt,
  linkExpiryMaxDays,
  linkExpiryDefaultDays,
  linkSharingAvailable,
}: Pick<
  VisibilityDialogProps,
  | 'currentVisibility'
  | 'linkExpiresAt'
  | 'linkExpiryMaxDays'
  | 'linkExpiryDefaultDays'
  | 'linkSharingAvailable'
>) {
  const currentDate = toLocalDateInputValue(linkExpiresAt)
  const bounds = linkExpiryBounds(linkExpiryMaxDays)
  const defaultDate = policyDefaultLinkExpiryDate(
    linkExpiryDefaultDays,
    linkExpiryMaxDays,
  )
  const stored = {
    date: currentDate ?? defaultDate,
    unlimited:
      currentVisibility === 'link'
        ? currentDate === null
        : linkExpiryDefaultDays === null,
  }
  const startsUnlimited = stored.unlimited && linkExpiryMaxDays === null
  return {
    minimumDate: bounds.min,
    maximumDate: bounds.max,
    defaultDate,
    suggestedDate:
      defaultDate ??
      policyDefaultLinkExpiryDate(SUGGESTED_EXPIRY_DAYS, linkExpiryMaxDays) ??
      bounds.min,
    stored,
    start: {
      linkExpiryDate: stored.date,
      linkExpiryUnlimited: startsUnlimited,
      linkExpiryTouched:
        linkSharingAvailable && startsUnlimited !== stored.unlimited,
    },
  }
}
