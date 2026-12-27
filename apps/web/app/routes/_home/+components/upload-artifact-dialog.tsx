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
import { UploadDropzone } from './upload-dropzone'
import {
  UploadMarkdownPaste,
  UploadMarkdownSubmit,
} from './upload-markdown-paste'
import { UploadInitialGrants } from './upload-initial-grants'
import {
  createUploadDialogState,
  resolveGrantEmailsForUpload,
  resolveUploadDialogState,
  uploadDialogReducer,
  type UploadSource,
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

const uploadDialogContentClassName =
  'max-h-dvh max-w-[var(--breakpoint-phone)] overflow-y-auto sm:max-w-[var(--breakpoint-phone)]'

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

const uploadProjectDefaultsClassName =
  'flex flex-col gap-[var(--spacing-2)] rounded-[var(--r-md)] border border-divider bg-muted p-3'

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
  const dropzoneRef = useRef<HTMLButtonElement>(null)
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
  const pasting = currentState.source === 'paste'
  const run = useUploadRun(open, pasting ? textareaRef : dropzoneRef)
  const { uploading } = run
  const homeDestinationLabel = t('move.inbox')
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

  const handleFiles = (picked: FileList | File[]) => {
    if (uploading) return
    const files = filterUploadFiles(Array.from(picked))
    const invalid =
      files.length === 0
        ? t('upload.error.missingFile')
        : validateFiles(files, t)
    if (invalid) run.refuse(invalid)
    else void startUpload(files)
  }

  const handleMarkdown = () => {
    if (uploading) return
    if (currentState.markdown.trim() === '')
      run.refuse(t('upload.error.emptyPaste'))
    else handleFiles([pastedMarkdownFile(currentState.markdown)])
  }

  const selectSource = (source: UploadSource) => {
    run.clear()
    dispatch({ type: 'source-selected', source })
  }

  const retry = (files: File[]) => {
    dropzoneRef.current?.focus()
    void startUpload(files)
  }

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
        closeDisabled={uploading}
        aria-busy={uploading || undefined}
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
      >
        <DialogHeader>
          <DialogTitle>{t('upload.hero.title')}</DialogTitle>
          <DialogDescription>{t('upload.hero.subtitle')}</DialogDescription>
        </DialogHeader>

        <UploadDestination
          destination={destination}
          homeDestinationLabel={homeDestinationLabel}
        />

        <UploadVisibilitySelector
          label={t('upload.visibility.label')}
          visibility={currentState.visibility}
          workspaceHd={workspaceHd}
          availableVisibilities={availableVisibilities}
          linkSharingAvailable={linkSharingAvailable}
          disabled={uploading}
          t={t}
          onSelect={(visibility) =>
            dispatch({ type: 'visibility-selected', visibility })
          }
        />
        <UploadSlackNotification
          visible={showSlackNotification}
          requiresReauthorization={
            destination?.slackRequiresReauthorization ?? false
          }
          disabled={slackNotifyDisabled}
          locked={uploading}
          channelName={destination?.slackChannelName ?? ''}
          onDisabledChange={setSlackNotifyDisabled}
        />
        <UploadAudienceNote
          destination={destination}
          visibility={currentState.visibility}
        />
        {currentState.visibility === 'private' ? (
          <UploadInitialGrants
            grantInput={currentState.grantInput}
            grantEmails={currentState.grantEmails}
            uploading={uploading}
            user={user}
            t={t}
            onGrantInputChange={(value) =>
              dispatch({ type: 'grant-input-changed', value })
            }
            onCommitGrantInput={(value) =>
              dispatch({ type: 'grant-input-committed', user, value })
            }
            onRemoveGrantEmail={(email) =>
              dispatch({ type: 'grant-email-removed', email })
            }
          />
        ) : null}

        <UploadSourceTabs
          source={currentState.source}
          locked={uploading}
          onSelect={selectSource}
          file={
            <UploadFilePanel
              ref={dropzoneRef}
              run={run}
              dragOver={currentState.dragOver}
              onDragOverChange={(dragOver) =>
                dispatch({ type: 'drag-over-changed', dragOver })
              }
              onFiles={handleFiles}
              onRetry={retry}
            />
          }
          paste={
            <UploadPastePanel
              ref={textareaRef}
              run={run}
              markdown={currentState.markdown}
              onMarkdownChange={(markdown) =>
                dispatch({ type: 'markdown-changed', markdown })
              }
              onSubmit={handleMarkdown}
            />
          }
        />
        <UploadConnectAiLink
          hidden={uploading}
          onNavigate={() => onOpenChange(false)}
        />
        <p role="status" className="sr-only">
          {run.announcement}
        </p>
      </DialogContent>
    </Dialog>
  )
}

function UploadSourceTabs({
  source,
  locked,
  onSelect,
  file,
  paste,
}: {
  source: UploadSource
  locked: boolean
  onSelect: (source: UploadSource) => void
  file: ReactNode
  paste: ReactNode
}) {
  const { t } = useT()
  return (
    <Tabs
      value={source}
      onValueChange={(value) => {
        if (!locked) onSelect(value as UploadSource)
      }}
      className="gap-4"
    >
      <TabsList
        className={uploadTabsListClassName}
        aria-label={t('upload.source.label')}
      >
        <TabsTrigger
          value="file"
          aria-disabled={locked || undefined}
          className={uploadTabClassName}
        >
          {t('upload.source.file')}
        </TabsTrigger>
        <TabsTrigger
          value="paste"
          aria-disabled={locked || undefined}
          className={uploadTabClassName}
        >
          {t('upload.source.paste')}
        </TabsTrigger>
      </TabsList>
      <TabsContent
        value="file"
        tabIndex={-1}
        className={uploadTabPanelClassName}
      >
        {file}
      </TabsContent>
      <TabsContent
        value="paste"
        tabIndex={-1}
        className={uploadTabPanelClassName}
      >
        {paste}
      </TabsContent>
    </Tabs>
  )
}

function UploadFilePanel({
  ref,
  run,
  dragOver,
  onDragOverChange,
  onFiles,
  onRetry,
}: {
  ref: Ref<HTMLButtonElement>
  run: UploadRun
  dragOver: boolean
  onDragOverChange: (dragOver: boolean) => void
  onFiles: (files: FileList | File[]) => void
  onRetry: (files: File[]) => void
}) {
  const { t } = useT()
  const id = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const directoryInputRef = useRef<HTMLInputElement>(null)
  const setDirectoryInputRef = useCallback(
    (element: HTMLInputElement | null) => {
      directoryInputRef.current = element
      configureDirectoryInput(element)
    },
    [],
  )
  const { uploading, failure, notice } = run
  return (
    <>
      <UploadDropzone
        ref={ref}
        id={id}
        dragOver={dragOver}
        busy={uploading}
        busyLabel={run.inFlight?.label ?? ''}
        invalid={failure !== null}
        problemId={failure ? run.problemId : undefined}
        noticeId={notice ? run.noticeId : undefined}
        label={t('upload.drop.label')}
        help={t('upload.drop.help')}
        limits={t('upload.drop.limits', UPLOAD_LIMITS_IN_MEGABYTES)}
        onOpenPicker={() => inputRef.current?.click()}
        onDragOverChange={onDragOverChange}
        onFiles={onFiles}
        onDropError={() => run.refuse(t('upload.error.dropReadFailed'))}
      />
      <UploadFeedback run={run} />
      <UploadFileInputs
        inputRef={inputRef}
        setDirectoryInputRef={setDirectoryInputRef}
        onChange={(event) => {
          if (event.currentTarget.files) onFiles(event.currentTarget.files)
          event.currentTarget.value = ''
        }}
      />
      <UploadActions run={run} onRetry={onRetry}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={uploading || undefined}
          className={cn(lockedClassName, uploadActionButtonClassName)}
          onClick={() => {
            if (!uploading) directoryInputRef.current?.click()
          }}
        >
          <FolderOpenIcon aria-hidden="true" />
          {t('upload.pick.folder')}
        </Button>
      </UploadActions>
    </>
  )
}

function UploadPastePanel({
  ref,
  run,
  markdown,
  onMarkdownChange,
  onSubmit,
}: {
  ref: Ref<HTMLTextAreaElement>
  run: UploadRun
  markdown: string
  onMarkdownChange: (markdown: string) => void
  onSubmit: () => void
}) {
  const { uploading, failure, notice } = run
  return (
    <UploadMarkdownPaste
      ref={ref}
      markdown={markdown}
      busy={uploading}
      invalid={failure !== null}
      problemId={failure ? run.problemId : undefined}
      noticeId={notice ? run.noticeId : undefined}
      onMarkdownChange={(next) => {
        run.clearFailure()
        onMarkdownChange(next)
      }}
      onSubmit={onSubmit}
    >
      <UploadFeedback run={run} />
      <UploadActions run={run}>
        <UploadMarkdownSubmit pending={uploading} />
      </UploadActions>
    </UploadMarkdownPaste>
  )
}

function UploadFeedback({
  run: { failure, notice, noticeText, problemId, noticeId },
}: {
  run: UploadRun
}) {
  if (failure) return <UploadProblem id={problemId} failure={failure} />
  if (!notice) return null
  return (
    <UploadNoticeLine id={noticeId} notice={notice}>
      {noticeText}
    </UploadNoticeLine>
  )
}

function UploadActions({
  run: { problemId, failure, uploading, inFlight, cancel },
  onRetry,
  children,
}: {
  run: UploadRun
  onRetry?: (files: File[]) => void
  children: ReactNode
}) {
  const { t } = useT()
  const location = useLocation()
  return (
    <div className={uploadPickersClassName}>
      {failure ? (
        <UploadProblemActions
          id={problemId}
          failure={failure}
          signInHref={signInReturnHref(location)}
          onRetry={onRetry}
        />
      ) : null}
      {children}
      {uploading && !inFlight?.opening ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={uploadActionButtonClassName}
          onClick={cancel}
        >
          {t('upload.cancel')}
        </Button>
      ) : null}
    </div>
  )
}

function UploadConnectAiLink({
  hidden,
  onNavigate,
}: {
  hidden: boolean
  onNavigate: () => void
}) {
  const { locale, t } = useT()
  if (hidden) return null
  return (
    <p className="m-0 text-center">
      <AppMoreLink
        className="text-xs"
        to={withLang('/connect', locale)}
        onClick={onNavigate}
      >
        {t('upload.connectAi')}
      </AppMoreLink>
    </p>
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
      <FieldContent>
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

function UploadFileInputs({
  inputRef,
  setDirectoryInputRef,
  onChange,
}: {
  inputRef: RefObject<HTMLInputElement | null>
  setDirectoryInputRef: (element: HTMLInputElement | null) => void
  onChange: (event: ChangeEvent<HTMLInputElement>) => void
}) {
  const { t } = useT()
  return (
    <>
      <input
        ref={inputRef}
        className="hidden"
        type="file"
        aria-label={t('picker.title')}
        accept={ACCEPTED_FILE_UPLOAD_TYPES}
        onChange={onChange}
      />
      <input
        ref={setDirectoryInputRef}
        className="hidden"
        type="file"
        aria-label={t('upload.pick.folder')}
        multiple
        accept={ACCEPTED_SITE_UPLOAD_TYPES}
        onChange={onChange}
      />
    </>
  )
}

function UploadDestination({
  destination,
  homeDestinationLabel,
}: {
  destination: UploadArtifactDialogProps['destination']
  homeDestinationLabel: string
}) {
  const { t } = useT()

  return (
    <div className={uploadDestinationClassName}>
      <span className={uploadDestinationLabelClassName}>
        {destination
          ? t('upload.destination.project')
          : t('upload.destination.home')}
      </span>
      <strong className={uploadDestinationBadgeClassName}>
        {destination ? (
          <StackIcon
            className={uploadDestinationIconClassName}
            size={16}
            aria-hidden="true"
          />
        ) : null}
        <span className={uploadDestinationNameClassName}>
          {destination?.label ?? homeDestinationLabel}
        </span>
      </strong>
    </div>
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
      <div className={uploadProjectDefaultsHeadClassName}>
        <strong className={uploadProjectDefaultsTitleClassName}>
          {t('projectShareDefaults.uploadTitle')}
        </strong>
        <span className={uploadProjectDefaultsMetaClassName}>
          {memberCountLabel(
            translator,
            'projectShareDefaults.count',
            countProjectMembers(defaults),
          )}
        </span>
      </div>
      <p className={uploadProjectDefaultsCopyClassName}>{description}</p>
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
