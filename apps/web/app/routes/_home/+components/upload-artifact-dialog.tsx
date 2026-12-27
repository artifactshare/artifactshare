import {
  useCallback,
  useId,
  useReducer,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- an upload problem renders its text before focus moves to the dropzone it describes
import { flushSync } from 'react-dom'
import { Link, useLocation, useNavigate, useRevalidator } from 'react-router'
import { FolderOpenIcon, StackIcon } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { FormProblem } from '~/components/form/form-problem'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { UserKindBadge } from '~/components/app/user-kind-badge'
import { AppMoreLink } from '~/components/app/app-more-link'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import {
  countProjectMembers,
  memberCountLabel,
  peopleBeforeBots,
} from '~/routes/_protected/+components/project-member-count'
import {
  isUploadShareableErrorCode,
  UPLOAD_SHAREABLE_ERROR_I18N,
  type UploadShareableErrorCode,
} from '~/lib/api-errors'
import type { Translator } from '~/lib/i18n'
import { useVisibleArea } from '~/hooks/use-visible-area'
import { lockedClassName } from '~/lib/locked-class-name'
import { pastedMarkdownFile } from '~/lib/pasted-markdown'
import { signInReturnHref } from '~/lib/session-expired'
import { withLang } from '~/lib/connect-link'
import type {
  EditableVisibility,
  ProjectBaseVisibility,
} from '~/lib/shareable-types'
import type { UserInfo } from '~/lib/user'
import { configureDirectoryInput } from '~/lib/directory-input'
import { UploadAudience } from './upload-audience'
import {
  UploadDropCue,
  UploadMarkdownField,
  UploadPickedFiles,
  UploadPickers,
  useFileDrop,
} from './upload-content'
import {
  createUploadDialogState,
  resolveGrantEmailsForUpload,
  resolveUploadDialogState,
  uploadDialogReducer,
} from './upload-artifact-dialog-state'
import {
  sendUpload,
  type UploadOutcome,
  type UploadRequest,
} from './upload-request'
import { UploadVisibilitySelector } from './upload-visibility-selector'
import {
  ACCEPTED_FILE_UPLOAD_TYPES,
  ACCEPTED_SITE_UPLOAD_TYPES,
  filterUploadFiles,
  UPLOAD_LIMITS_IN_MEGABYTES,
  uploadPathsForFiles,
  validateFiles,
} from '~/lib/upload-artifact-validation'
import { uploadReturnTo } from '~/lib/home-upload-query'
import { cn } from '~/lib/utils'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from '~/components/ui/field'
import {
  UpgradeRequestPanel,
  type UpgradeRequestView,
} from '~/components/app/upgrade-request-panel'
import { Checkbox } from '~/components/ui/checkbox'

const uploadDialogContentClassName = cn(
  'grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0',
  'h-[min(30rem,calc(100dvh-4rem))] sm:max-w-160',
  'max-nav:top-[var(--visible-top,0px)] max-nav:left-0 max-nav:h-[var(--visible-height,100dvh)] max-nav:max-w-none max-nav:translate-none max-nav:rounded-none max-nav:ring-0',
  '[&>[data-slot=dialog-close]]:max-nav:right-1 [&>[data-slot=dialog-close]]:max-nav:size-11 [&>[data-slot=dialog-close]]:max-nav:top-1.5 [&>[data-slot=dialog-close]]:top-2.5 [&>[data-slot=dialog-close]]:right-2.5',
)

const uploadDestinationClassName =
  'text-muted-foreground grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-[var(--spacing-2)] border-0 bg-transparent p-0 text-xs'

const uploadDestinationLabelClassName = 'whitespace-nowrap'

const uploadDestinationBadgeClassName =
  'inline-flex min-h-6 max-w-full min-w-0 items-center justify-self-start gap-1.25 overflow-hidden rounded-full border border-border bg-muted px-2 py-0.5 font-semibold text-ellipsis whitespace-nowrap text-foreground'

const uploadDestinationIconClassName = 'shrink-0 text-link'

const uploadDestinationNameClassName = 'min-w-0 overflow-hidden text-ellipsis'

const uploadTabsListClassName =
  'w-full max-sm:group-data-horizontal/tabs:h-auto'

const uploadTabClassName = cn(lockedClassName, 'max-sm:min-h-11')

const uploadTabPanelClassName = 'grid gap-4'

const uploadPickersClassName =
  'flex flex-wrap justify-center gap-[var(--spacing-2)]'

const uploadActionButtonClassName = 'max-sm:min-h-11'

const uploadNoticeClassName = 'text-muted-foreground text-xs text-pretty'

const uploadNoticeLinkClassName =
  'text-link font-medium underline-offset-4 hover:underline'

const uploadProjectDefaultsClassName = 'flex flex-col gap-1'

const uploadProjectDefaultsHeadClassName =
  'flex items-baseline justify-between gap-3'

const uploadProjectDefaultsTitleClassName = 'text-xs'

const uploadProjectDefaultsMetaClassName = 'text-muted-foreground text-xs'

const uploadProjectDefaultsCopyClassName = 'text-muted-foreground m-0 text-xs'

const uploadProjectDefaultsListClassName =
  'mt-2 flex max-h-30 list-none flex-col gap-[var(--spacing-1)] overflow-y-auto p-0'

const uploadProjectDefaultsRowClassName =
  'flex min-w-0 items-center gap-[var(--spacing-2)]'

const uploadProjectDefaultsNameClassName =
  'min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs'

const uploadProjectDefaultsExternalClassName = 'text-xs font-semibold text-link'

export function shouldShowSlackNotification(
  hasSlackChannel: boolean | undefined,
  visibility: EditableVisibility,
) {
  return Boolean(hasSlackChannel && visibility !== 'private')
}

const TERMINAL_UPLOAD_ERRORS = new Set<UploadShareableErrorCode>([
  'link-publish-rate-limited',
  'self-upload-disabled',
  'workspace-access-revoked',
  'workspace-unavailable',
  'contributor-limit-exceeded',
  'invalid-grants',
  'quota-exceeded',
  'too-large',
  'unsupported-type',
  'file-too-large',
  'path-too-long',
  'path-too-deep',
  'duplicate-path',
  'missing-entrypoint',
  'invalid-path',
  'too-many-files',
  'missing-file',
])

interface UploadArtifactDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultVisibility: EditableVisibility
  workspaceHd?: string | null
  availableVisibilities: ReadonlyArray<EditableVisibility>
  linkSharingAvailable?: boolean
  user: UserInfo
  destination?: {
    containerId: string
    label: string
    baseVisibility?: ProjectBaseVisibility
    hasSlackChannel?: boolean
    slackChannelName?: string | null
    slackRequiresReauthorization?: boolean
    shareDefaults?: ReadonlyArray<ProjectUploadShareDefault>
  } | null
}

type ProjectUploadShareDefault = {
  id: string
  email: string
  isExternal: boolean
  user: { name: string | null; kind: 'human' | 'bot' } | null
}

type UploadFailure = {
  message: string
  retry: File[] | null
  signIn: 'session' | 'self-upload' | null
  checkFiles: boolean
  upgradeRequest: UpgradeRequestView | null
}

type UploadNotice = { kind: 'canceled' } | { kind: 'saved'; id: string }

type InFlight = { label: string; opening: boolean }

type FailedUpload = Exclude<UploadOutcome, { kind: 'uploaded' | 'aborted' }>

const settledFailure = {
  retry: null,
  signIn: null,
  checkFiles: false,
  upgradeRequest: null,
}

function uploadFailure(
  outcome: FailedUpload,
  files: File[],
  t: Translator['t'],
): UploadFailure {
  const settled = settledFailure
  switch (outcome.kind) {
    case 'offline':
      return {
        ...settled,
        message: t('upload.error.offline'),
        retry: files,
      }
    case 'signed-out':
      return { ...settled, message: t('reauth.body'), signIn: 'session' }
    case 'unconfirmed':
      return {
        ...settled,
        message: t('upload.error.unconfirmed'),
        checkFiles: true,
      }
    case 'refused': {
      const { code } = outcome
      const key =
        outcome.staticSite && code === 'unsupported-type'
          ? 'upload.error.unsupportedBundleType'
          : isUploadShareableErrorCode(code)
            ? UPLOAD_SHAREABLE_ERROR_I18N[code]
            : 'upload.error.generic'
      return {
        message: t(key),
        retry: isTerminalUploadError(code) ? null : files,
        signIn: code === 'self-upload-disabled' ? 'self-upload' : null,
        checkFiles: false,
        upgradeRequest: outcome.upgradeRequest,
      }
    }
  }
}

function singleFileName(files: File[]) {
  const [path = ''] = uploadPathsForFiles(files)
  return path.split('/').at(-1) ?? path
}

function uploadingLabel(files: File[], t: Translator['t']) {
  return files.length === 1
    ? t('upload.drop.uploadingFile', { name: singleFileName(files) })
    : t('upload.drop.uploadingFiles', { n: files.length })
}

function openingLabel(files: File[], t: Translator['t']) {
  return files.length === 1
    ? t('upload.drop.opening', { name: singleFileName(files) })
    : t('upload.drop.openingSite')
}

function useSlackNotifyOptOut(open: boolean) {
  const [disabled, setDisabled] = useState(false)
  useAdjustOnChange(open, () => setDisabled(false))
  return [disabled, setDisabled] as const
}

function useUploadRun(
  open: boolean,
  targetRef: RefObject<HTMLButtonElement | HTMLTextAreaElement | null>,
) {
  const { t } = useT()
  const id = useId()
  const [failure, setFailure] = useState<UploadFailure | null>(null)
  const [notice, setNotice] = useState<UploadNotice | null>(null)
  useAdjustOnChange(open, () => {
    setFailure(null)
    setNotice(null)
  })
  const [inFlight, setInFlight] = useState<InFlight | null>(null)
  const submission = useClientSubmitLock<'upload'>()
  const problem = useProblemFocus()
  const controllerRef = useRef<AbortController | null>(null)
  const navigate = useNavigate()
  const location = useLocation()
  const revalidator = useRevalidator()
  const uploading = submission.pending !== null

  const settle = () => {
    submission.release()
    setInFlight(null)
  }

  const clearFailure = () => {
    problem.clear()
    setFailure(null)
  }

  const showFailure = (next: UploadFailure, settleFirst: () => void) => {
    flushSync(() => {
      settleFirst()
      setFailure(next)
    })
    problem.show(targetRef.current, next.message)
  }

  const start = async (
    files: File[],
    request: UploadRequest,
    onOpened: () => void,
  ) => {
    if (!submission.acquire('upload')) return
    clearFailure()
    setNotice(null)
    setInFlight({ label: uploadingLabel(files, t), opening: false })
    const controller = new AbortController()
    controllerRef.current = controller
    const outcome = await sendUpload(files, request, controller.signal)
    controllerRef.current = null
    if (outcome.kind === 'uploaded' && !outcome.afterCancel) {
      setInFlight({ label: openingLabel(files, t), opening: true })
      void revalidator.revalidate()
      await navigate(`/a/${outcome.id}`, {
        state: { galleryReturnTo: uploadReturnTo(location) },
      })
      onOpened()
      toast.success(t('upload.toast.uploaded'))
      return
    }
    if (outcome.kind !== 'refused' && outcome.kind !== 'signed-out')
      void revalidator.revalidate()
    if (outcome.kind === 'uploaded' || outcome.kind === 'aborted') {
      settle()
      setNotice(
        outcome.kind === 'uploaded'
          ? { kind: 'saved', id: outcome.id }
          : { kind: 'canceled' },
      )
      return
    }
    showFailure(uploadFailure(outcome, files, t), settle)
  }

  const noticeText = !notice
    ? null
    : t(
        notice.kind === 'saved'
          ? 'upload.savedBeforeCancel'
          : 'upload.canceled',
      )

  const abortWhenDismissed = useCallback(
    () => () => controllerRef.current?.abort(),
    [],
  )

  return {
    problemId: `${id}-problem`,
    noticeId: `${id}-notice`,
    uploading,
    inFlight,
    failure,
    notice,
    noticeText,
    announcement: uploading
      ? inFlight?.label
      : (problem.announcement ?? noticeText),
    start,
    refuse: (message: string) =>
      showFailure({ ...settledFailure, message }, () => setNotice(null)),
    cancel: () => {
      controllerRef.current?.abort()
      targetRef.current?.focus()
    },
    clearFailure,
    clear: () => {
      clearFailure()
      setNotice(null)
    },
    abortWhenDismissed,
  }
}

type UploadRun = ReturnType<typeof useUploadRun>

export function UploadArtifactDialog({
  open,
  onOpenChange,
  defaultVisibility,
  workspaceHd = null,
  availableVisibilities,
  linkSharingAvailable = true,
  user,
  destination = null,
}: UploadArtifactDialogProps) {
  const { t } = useT()
  const clearRef = useRef<HTMLButtonElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const [state, dispatch] = useReducer(
    uploadDialogReducer,
    { defaultVisibility, open },
    createUploadDialogState,
  )
  const [slackNotifyDisabled, setSlackNotifyDisabled] =
    useSlackNotifyOptOut(open)
  const currentState = resolveUploadDialogState(state, {
    defaultVisibility,
    open,
  })
  const { files } = currentState
  const run = useUploadRun(open, files ? clearRef : textareaRef)
  const { uploading, failure, notice } = run
  const problemId = failure ? run.problemId : notice ? run.noticeId : undefined
  const location = useLocation()
  const visibleArea = useVisibleArea()
  if (currentState !== state) {
    dispatch({ type: 'props-changed', defaultVisibility, open })
  }

  const startUpload = (files: File[]) =>
    run.start(
      files,
      {
        visibility: currentState.visibility,
        grantEmails:
          currentState.visibility === 'private'
            ? resolveGrantEmailsForUpload(
                currentState.grantEmails,
                currentState.grantInput,
                user,
              )
            : [],
        containerId: destination?.containerId ?? null,
        slackNotifyDisabled,
      },
      () => dispatch({ type: 'uploaded' }),
    )

  const pickFiles = (picked: FileList | File[]) => {
    if (uploading) return
    const next = filterUploadFiles(Array.from(picked))
    const invalid =
      next.length === 0 ? t('upload.error.missingFile') : validateFiles(next, t)
    if (invalid) {
      run.refuse(invalid)
      return
    }
    run.clear()
    dispatch({ type: 'files-picked', files: next })
  }

  const clearFiles = () => {
    if (uploading) return
    run.clear()
    flushSync(() => dispatch({ type: 'files-cleared' }))
    textareaRef.current?.focus()
  }

  const submit = () => {
    if (uploading) return
    if (files) {
      void startUpload(files)
      return
    }
    if (currentState.markdown.trim() === '') {
      run.refuse(t('upload.error.nothingToUpload'))
      return
    }
    const pasted = [pastedMarkdownFile(currentState.markdown)]
    const invalid = validateFiles(pasted, t)
    if (invalid) run.refuse(invalid)
    else void startUpload(pasted)
  }

  const drop = useFileDrop({
    locked: uploading,
    onDragOverChange: (dragOver) =>
      dispatch({ type: 'drag-over-changed', dragOver }),
    onFiles: pickFiles,
    onDropError: () => run.refuse(t('upload.error.dropReadFailed')),
  })

  const showSlackNotification = shouldShowSlackNotification(
    destination?.hasSlackChannel,
    currentState.visibility,
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !uploading) onOpenChange(next)
      }}
    >
      <DialogContent
        ref={run.abortWhenDismissed}
        className={uploadDialogContentClassName}
        style={visibleArea}
        closeDisabled={uploading}
        aria-busy={uploading || undefined}
        aria-describedby={undefined}
        onOpenAutoFocus={() => {
          openerRef.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current
          if (!opener || !opener.isConnected || opener.offsetParent === null)
            return
          event.preventDefault()
          opener.focus({ preventScroll: true })
        }}
        {...drop}
      >
        <DialogTitle className="border-divider max-nav:h-14 max-nav:pl-4 max-nav:text-base flex h-12 items-center border-b pr-12 pl-5 text-sm font-semibold">
          <UploadTitle destination={destination?.label ?? null} />
        </DialogTitle>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          {files ? (
            <UploadPickedFiles
              ref={clearRef}
              files={files}
              busy={uploading}
              problemId={problemId}
              onClear={clearFiles}
            />
          ) : (
            <UploadMarkdownField
              ref={textareaRef}
              markdown={currentState.markdown}
              busy={uploading}
              invalid={failure !== null}
              describedBy={problemId}
              onMarkdownChange={(markdown) => {
                run.clear()
                dispatch({ type: 'markdown-changed', markdown })
              }}
              onFiles={pickFiles}
            />
          )}
          {failure || notice ? (
            <div className="border-divider bg-muted max-nav:px-4 flex shrink-0 items-center justify-between gap-3 border-t px-5 py-2.5">
              {failure ? (
                <UploadProblem id={run.problemId} failure={failure} />
              ) : notice ? (
                <UploadNoticeLine id={run.noticeId} notice={notice}>
                  {run.noticeText}
                </UploadNoticeLine>
              ) : null}
              {failure ? (
                <UploadProblemActions
                  id={run.problemId}
                  failure={failure}
                  signInHref={signInReturnHref(location)}
                />
              ) : null}
            </div>
          ) : null}
          {showSlackNotification ? (
            <div className="border-divider max-nav:px-4 shrink-0 border-t px-5 py-2.5">
              <UploadSlackNotification
                visible
                requiresReauthorization={
                  destination?.slackRequiresReauthorization ?? false
                }
                disabled={slackNotifyDisabled}
                locked={uploading}
                channelName={destination?.slackChannelName ?? ''}
                onDisabledChange={setSlackNotifyDisabled}
              />
            </div>
          ) : null}
          <div className="border-divider max-nav:gap-1 max-nav:px-2 max-nav:py-2 max-nav:pb-[max(var(--spacing-2),env(safe-area-inset-bottom))] flex shrink-0 items-center gap-2 border-t px-2.5 py-2.5">
            {uploading ? (
              <Button
                type="button"
                variant="ghost"
                aria-disabled={run.inFlight?.opening || undefined}
                className={cn(lockedClassName, 'max-nav:h-11')}
                onClick={() => {
                  if (!run.inFlight?.opening) run.cancel()
                }}
              >
                {t('upload.dialog.stop')}
              </Button>
            ) : (
              <UploadPickers onFiles={pickFiles} />
            )}
            <div className="flex min-w-0 flex-1 justify-end">
              <UploadAudience
                visibility={currentState.visibility}
                availableVisibilities={availableVisibilities}
                linkSharingAvailable={linkSharingAvailable}
                projectBase={
                  destination
                    ? (destination.baseVisibility ?? 'workspace')
                    : null
                }
                grantEmails={currentState.grantEmails}
                grantInput={currentState.grantInput}
                locked={uploading}
                user={user}
                note={
                  <UploadAudienceNote
                    destination={destination}
                    visibility={currentState.visibility}
                  />
                }
                dispatch={dispatch}
              />
            </div>
            <Button
              type="submit"
              aria-keyshortcuts="Meta+Enter Control+Enter"
              pending={uploading}
              pendingLabel={t('upload.dialog.sending')}
              className="max-nav:h-11 px-3.5"
            >
              {t('upload.paste.submit')}
            </Button>
          </div>
        </form>
        {currentState.dragOver ? <UploadDropCue /> : null}
        <p role="status" className="sr-only">
          {run.announcement}
        </p>
      </DialogContent>
    </Dialog>
  )
}

function UploadTitle({ destination }: { destination: string | null }) {
  const { t } = useT()
  if (destination === null) return t('upload.dialog.title')
  const [before, after] = t('upload.dialog.titleIn', {
    name: '{name}',
  }).split('{name}')
  return (
    <>
      <span className="shrink-0 whitespace-pre">{before}</span>
      <span className="truncate">{destination}</span>
      <span className="shrink-0 whitespace-pre">{after}</span>
    </>
  )
}

function UploadNoticeLine({
  id,
  notice,
  children,
}: {
  id: string
  notice: UploadNotice
  children: ReactNode
}) {
  const { t } = useT()
  return (
    <p id={id} className={uploadNoticeClassName}>
      {children}
      {notice.kind === 'saved' ? (
        <>
          {' '}
          <Link className={uploadNoticeLinkClassName} to={`/a/${notice.id}`}>
            {t('upload.openFile')}
          </Link>
        </>
      ) : null}
    </p>
  )
}

function UploadProblem({
  id,
  failure,
}: {
  id: string
  failure: UploadFailure
}) {
  return failure.upgradeRequest ? (
    <UpgradeRequestPanel
      request={failure.upgradeRequest}
      existingErrorLine={failure.message}
      errorLineId={id}
      announce={false}
    />
  ) : (
    <FormProblem id={id}>{failure.message}</FormProblem>
  )
}

function UploadProblemActions({
  id,
  failure,
  signInHref,
  onRetry,
}: {
  id: string
  failure: UploadFailure
  signInHref: string
  onRetry?: (files: File[]) => void
}) {
  const { t } = useT()
  const { retry, signIn, checkFiles } = failure
  return (
    <>
      {retry && onRetry ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={uploadActionButtonClassName}
          aria-describedby={id}
          onClick={() => onRetry(retry)}
        >
          {t('upload.retry')}
        </Button>
      ) : null}
      {signIn ? (
        <Button
          asChild
          variant="outline"
          size="sm"
          className={uploadActionButtonClassName}
        >
          <Link
            to={signIn === 'session' ? signInHref : '/sign-in'}
            aria-describedby={id}
          >
            {t(
              signIn === 'session'
                ? 'reauth.cta'
                : 'upload.selfUploadDisabled.cta',
            )}
          </Link>
        </Button>
      ) : null}
      {checkFiles ? (
        <Button
          asChild
          variant="outline"
          size="sm"
          className={uploadActionButtonClassName}
        >
          <Link to="/files" aria-describedby={id}>
            {t('home.myFiles')}
          </Link>
        </Button>
      ) : null}
    </>
  )
}

function UploadSlackNotification({
  visible,
  requiresReauthorization,
  disabled,
  locked,
  channelName,
  onDisabledChange,
}: {
  visible: boolean
  requiresReauthorization: boolean
  disabled: boolean
  locked: boolean
  channelName: string
  onDisabledChange: (disabled: boolean) => void
}) {
  const { t } = useT()
  const id = useId()
  if (!visible) return null
  if (requiresReauthorization) {
    return (
      <Alert>
        <AlertDescription>
          {t('project.slack.reauthorizationWarning')}
        </AlertDescription>
      </Alert>
    )
  }
  return (
    <Field orientation="horizontal" data-disabled={locked || undefined}>
      <Checkbox
        id={`${id}-slack`}
        aria-describedby={`${id}-slack-description`}
        checked={disabled}
        aria-disabled={locked || undefined}
        className={lockedClassName}
        onCheckedChange={(checked) => {
          if (!locked) onDisabledChange(checked === true)
        }}
      />
      <FieldContent className="flex-row flex-wrap items-baseline gap-x-3 gap-y-0">
        <FieldLabel htmlFor={`${id}-slack`}>
          {t('upload.slackNotify.optOut')}
        </FieldLabel>
        <FieldDescription id={`${id}-slack-description`}>
          {t('upload.slackNotify.description', { channel: channelName })}
        </FieldDescription>
      </FieldContent>
    </Field>
  )
}

function UploadProjectAudience({
  defaults,
  baseVisibility,
}: {
  defaults: ReadonlyArray<ProjectUploadShareDefault>
  baseVisibility: ProjectBaseVisibility
}) {
  const translator = useT()
  const { t, tPlural } = translator
  const externalCount = defaults.filter((entry) => entry.isExternal).length
  const description =
    baseVisibility === 'workspace'
      ? t('projectShareDefaults.uploadDescriptionWorkspace')
      : t('projectShareDefaults.uploadDescription')

  return (
    <section className={uploadProjectDefaultsClassName}>
      <p className={uploadProjectDefaultsCopyClassName}>
        {description}{' '}
        <span className="whitespace-nowrap tabular-nums">
          {memberCountLabel(
            translator,
            'projectShareDefaults.count',
            countProjectMembers(defaults),
          )}
        </span>
      </p>
      {externalCount > 0 ? (
        <p className={uploadProjectDefaultsCopyClassName}>
          {tPlural('projectShareDefaults.externalNotice', externalCount)}
        </p>
      ) : null}
      <ul className={uploadProjectDefaultsListClassName}>
        {peopleBeforeBots(defaults).map((entry) => (
          <li key={entry.id} className={uploadProjectDefaultsRowClassName}>
            <span className={uploadProjectDefaultsNameClassName}>
              {entry.user?.kind === 'bot'
                ? (entry.user.name ?? entry.email)
                : entry.email}
            </span>
            <UserKindBadge kind={entry.user?.kind} />
            {entry.isExternal ? (
              <small className={uploadProjectDefaultsExternalClassName}>
                {t('projectShareDefaults.external')}
              </small>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

function isTerminalUploadError(code: string | undefined): boolean {
  return isUploadShareableErrorCode(code) && TERMINAL_UPLOAD_ERRORS.has(code)
}

function UploadAudienceNote({
  destination,
  visibility,
}: {
  destination: UploadArtifactDialogProps['destination']
  visibility: EditableVisibility
}) {
  const projectShareDefaults = destination?.shareDefaults ?? []
  return destination &&
    visibility === 'project' &&
    projectShareDefaults.length > 0 ? (
    <UploadProjectAudience
      defaults={projectShareDefaults}
      baseVisibility={destination.baseVisibility ?? 'workspace'}
    />
  ) : null
}
