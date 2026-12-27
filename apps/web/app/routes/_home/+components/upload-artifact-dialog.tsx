import {
  useCallback,
  useId,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- an upload problem renders its text before focus moves to the dropzone it describes
import { flushSync } from 'react-dom'
import { Link, useLocation, useNavigate, useRevalidator } from 'react-router'
import { PlugsConnectedIcon } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { FormProblem } from '~/components/form/form-problem'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '~/components/ui/dialog'
import { UserKindBadge } from '~/components/app/user-kind-badge'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { useProblemFocus, type ProblemTarget } from '~/hooks/use-problem-focus'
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
} from '~/lib/api-errors'
import type { Translator } from '~/lib/i18n'
import { useVisibleArea } from '~/hooks/use-visible-area'
import { lockedClassName } from '~/lib/locked-class-name'
import {
  areImages,
  imageDescriptionRange,
  imageMarkdown,
  imageName,
  imagesInMarkdown,
  namePastedImages,
  pastedImagesProblem,
} from '~/lib/pasted-images'
import { pastedMarkdownFile } from '~/lib/pasted-markdown'
import { withLang } from '~/lib/connect-link'
import { submitOnModEnter } from '~/lib/submit-on-mod-enter'
import { parseGrantEmails } from '~/lib/grant-emails'
import { signInReturnHref } from '~/lib/session-expired'
import type {
  EditableVisibility,
  ProjectBaseVisibility,
} from '~/lib/shareable-types'
import type { UserInfo } from '~/lib/user'
import { UploadAudience } from './upload-audience'
import {
  describeFiles,
  insertText,
  UploadDropCue,
  UploadImages,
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
  type UploadDialogAction,
} from './upload-artifact-dialog-state'
import {
  sendUpload,
  type UploadOutcome,
  type UploadRequest,
} from './upload-request'
import {
  filterUploadFiles,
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
  'max-nav:max-h-none h-120 max-h-11/12 sm:max-w-160',
  'max-nav:top-[var(--visible-top,0px)] max-nav:left-0 max-nav:h-[var(--visible-height,100dvh)] max-nav:max-w-none max-nav:translate-none max-nav:rounded-none max-nav:ring-0',
  '[&>[data-slot=dialog-close]]:max-nav:right-1 [&>[data-slot=dialog-close]]:max-nav:size-11 [&>[data-slot=dialog-close]]:max-nav:top-1.5 [&>[data-slot=dialog-close]]:top-2.5 [&>[data-slot=dialog-close]]:right-2.5',
)

const uploadActionButtonClassName = 'max-sm:min-h-11'

const uploadNoticeClassName = 'text-muted-foreground text-xs text-pretty'

const uploadNoticeLinkClassName =
  'text-link font-medium underline-offset-4 hover:underline'

const uploadProjectDefaultsClassName = 'flex flex-col gap-1'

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

interface UploadArtifactDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultVisibility: EditableVisibility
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
  signIn: 'session' | 'self-upload' | null
  checkFiles: boolean
  upgradeRequest: UpgradeRequestView | null
}

type UploadNotice = { kind: 'canceled' } | { kind: 'saved'; id: string }

type InFlight = { label: string; opening: boolean }

type FailedUpload = Exclude<UploadOutcome, { kind: 'uploaded' | 'aborted' }>

const settledFailure = {
  signIn: null,
  checkFiles: false,
  upgradeRequest: null,
}

function uploadFailure(
  outcome: FailedUpload,
  t: Translator['t'],
): UploadFailure {
  const settled = settledFailure
  switch (outcome.kind) {
    case 'offline':
      return {
        ...settled,
        message: t('upload.error.offline'),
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

  const showFailure = (
    next: UploadFailure,
    settleFirst: () => void,
    target?: ProblemTarget,
  ) => {
    flushSync(() => {
      settleFirst()
      setFailure(next)
    })
    problem.show(target ?? targetRef.current, next.message)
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
    showFailure(uploadFailure(outcome, t), settle)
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
    refuse: (message: string, target?: ProblemTarget) =>
      showFailure(
        { ...settledFailure, message },
        () => setNotice(null),
        target,
      ),
    announce: problem.say,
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

function useUploadComposer({
  open,
  defaultVisibility,
  user,
  destination = null,
}: Pick<
  UploadArtifactDialogProps,
  'open' | 'defaultVisibility' | 'user' | 'destination'
>) {
  const { t } = useT()
  const submitRef = useRef<HTMLButtonElement>(null)
  const audienceRef = useRef<HTMLButtonElement>(null)
  const fileNameId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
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
  const run = useUploadRun(open, files ? submitRef : textareaRef)
  const { uploading, failure, notice } = run
  const problemId = failure ? run.problemId : notice ? run.noticeId : undefined
  if (currentState !== state) {
    dispatch({ type: 'props-changed', defaultVisibility, open })
  }

  const images = imagesInMarkdown(currentState.markdown, currentState.images)

  const startUpload = (chosen: File[]) =>
    run.start(
      chosen,
      {
        images: files ? [] : images,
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

  const addImages = async (picked: File[]) => {
    const added = await namePastedImages(picked, currentState.images)
    if ('unsupported' in added) {
      run.refuse(
        t('upload.error.unsupportedImage', { name: added.unsupported }),
      )
      return
    }
    const problem = pastedImagesProblem(currentState.markdown, [
      ...images,
      ...added.images,
    ])
    if (problem) {
      run.refuse(t(problem))
      return
    }
    flushSync(() => dispatch({ type: 'images-added', images: added.images }))
    const field = textareaRef.current
    if (!field) return
    insertText(
      field,
      imageMarkdown(
        added.images,
        field.value.slice(0, field.selectionStart),
        field.value.slice(field.selectionEnd),
      ),
    )
    run.announce(t('upload.image.added', { n: added.images.length }))
  }

  const describeImage = (path: string) => {
    const field = textareaRef.current
    const range = imageDescriptionRange(currentState.markdown, path)
    if (!field || !range) return
    field.setSelectionRange(range.start, range.end)
    if (range.start === range.end) insertText(field, imageName(path))
    field.setSelectionRange(range.start, field.value.indexOf(']', range.start))
    field.focus()
  }

  const pickFiles = (picked: FileList | File[]) => {
    if (uploading) return
    const next = filterUploadFiles(Array.from(picked))
    if (areImages(next)) {
      void addImages(next)
      return
    }
    const invalid =
      next.length === 0 ? t('upload.error.missingFile') : validateFiles(next, t)
    if (invalid) {
      run.refuse(invalid)
      return
    }
    run.clear()
    flushSync(() => dispatch({ type: 'files-picked', files: next }))
    if (document.activeElement === document.body) submitRef.current?.focus()
    else run.announce(describeFiles(next).name)
  }

  const clearFiles = () => {
    if (uploading) return
    run.clear()
    flushSync(() => dispatch({ type: 'files-cleared' }))
    textareaRef.current?.focus()
  }

  const submit = () => {
    if (uploading) return
    const unresolved = currentState.grantInput.trim()
    if (
      currentState.visibility === 'private' &&
      unresolved !== '' &&
      parseGrantEmails(unresolved, user.email).length === 0
    ) {
      run.refuse(
        t('upload.audience.unresolved', { name: unresolved }),
        audienceRef.current,
      )
      return
    }
    if (files) {
      void startUpload(files)
      return
    }
    if (currentState.markdown.trim() === '') {
      run.refuse(t('upload.error.nothingToUpload'))
      return
    }
    const pasted = [pastedMarkdownFile(currentState.markdown)]
    const imagesProblem = pastedImagesProblem(currentState.markdown, images)
    const invalid = imagesProblem ? t(imagesProblem) : validateFiles(pasted, t)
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

  return {
    state: currentState,
    run,
    problemId,
    fileNameId,
    submitRef,
    audienceRef,
    textareaRef,
    slackNotifyDisabled,
    setSlackNotifyDisabled,
    drop,
    images,
    pickFiles,
    describeImage,
    clearFiles,
    submit,
    changeMarkdown: (markdown: string) => {
      run.clear()
      dispatch({ type: 'markdown-changed', markdown })
    },
    changeAudience: (action: UploadDialogAction) => {
      run.clear()
      dispatch(action)
    },
  }
}

type UploadComposer = ReturnType<typeof useUploadComposer>

export function UploadArtifactDialog({
  open,
  onOpenChange,
  defaultVisibility,
  availableVisibilities,
  linkSharingAvailable = true,
  user,
  destination = null,
}: UploadArtifactDialogProps) {
  const composer = useUploadComposer({
    open,
    defaultVisibility,
    user,
    destination,
  })
  const { state, run, problemId, fileNameId, submitRef, textareaRef } = composer
  const { files } = state
  const { uploading } = run
  const openerRef = useRef<HTMLElement | null>(null)
  const visibleArea = useVisibleArea()
  const showSlackNotification = shouldShowSlackNotification(
    destination?.hasSlackChannel,
    state.visibility,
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
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          openerRef.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null
          ;(textareaRef.current ?? submitRef.current)?.focus()
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current
          if (!opener || !opener.isConnected || opener.offsetParent === null)
            return
          event.preventDefault()
          opener.focus({ preventScroll: true })
        }}
        {...composer.drop}
      >
        <div className="border-divider max-nav:h-14 max-nav:gap-1 max-nav:pr-12 max-nav:pl-4 flex h-12 items-center gap-3 border-b pr-11 pl-5">
          <DialogTitle className="max-nav:text-base flex min-w-0 flex-1 items-center text-sm font-semibold">
            <UploadTitle destination={destination?.label ?? null} />
          </DialogTitle>
          <UploadConnectAi />
        </div>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            composer.submit()
          }}
          onKeyDown={submitOnModEnter}
        >
          {files ? (
            <UploadPickedFiles
              nameId={fileNameId}
              files={files}
              busy={uploading}
              onClear={composer.clearFiles}
            />
          ) : (
            <>
              <UploadMarkdownField
                ref={textareaRef}
                markdown={state.markdown}
                busy={uploading}
                invalid={run.failure !== null}
                describedBy={problemId}
                onMarkdownChange={composer.changeMarkdown}
                onFiles={composer.pickFiles}
              />
              <UploadImages
                images={composer.images}
                busy={uploading}
                onDescribe={composer.describeImage}
              />
            </>
          )}
          <UploadMessage run={run} />
          {showSlackNotification ? (
            <div className="border-divider max-nav:px-4 shrink-0 border-t px-5 py-2.5">
              <UploadSlackNotification
                visible
                requiresReauthorization={
                  destination?.slackRequiresReauthorization ?? false
                }
                disabled={composer.slackNotifyDisabled}
                locked={uploading}
                channelName={destination?.slackChannelName ?? ''}
                onDisabledChange={composer.setSlackNotifyDisabled}
              />
            </div>
          ) : null}
          <UploadFooter
            composer={composer}
            availableVisibilities={availableVisibilities}
            linkSharingAvailable={linkSharingAvailable}
            user={user}
            destination={destination}
          />
        </form>
        {state.dragOver ? <UploadDropCue /> : null}
        <p role="status" className="sr-only">
          {run.announcement}
        </p>
      </DialogContent>
    </Dialog>
  )
}

function UploadFooter({
  composer,
  availableVisibilities,
  linkSharingAvailable,
  user,
  destination,
}: {
  composer: UploadComposer
  linkSharingAvailable: boolean
} & Pick<
  UploadArtifactDialogProps,
  'availableVisibilities' | 'user' | 'destination'
>) {
  const { t } = useT()
  const { state, run, problemId, fileNameId } = composer
  const { uploading } = run
  return (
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
        <UploadPickers onFiles={composer.pickFiles} />
      )}
      <div className="flex min-w-0 flex-1 justify-end">
        <UploadAudience
          ref={composer.audienceRef}
          describedBy={problemId}
          visibility={state.visibility}
          availableVisibilities={availableVisibilities}
          linkSharingAvailable={linkSharingAvailable}
          projectBase={
            destination ? (destination.baseVisibility ?? 'workspace') : null
          }
          grantEmails={state.grantEmails}
          grantInput={state.grantInput}
          locked={uploading}
          user={user}
          note={
            <UploadAudienceNote
              destination={destination}
              visibility={state.visibility}
            />
          }
          dispatch={composer.changeAudience}
        />
      </div>
      <Button
        ref={composer.submitRef}
        type="submit"
        aria-describedby={
          state.files
            ? [problemId, fileNameId].filter(Boolean).join(' ')
            : undefined
        }
        aria-keyshortcuts="Meta+Enter Control+Enter"
        pending={uploading}
        pendingLabel={t('upload.dialog.sending')}
        className="max-nav:h-11 px-3.5"
      >
        {t('upload.paste.submit')}
      </Button>
    </div>
  )
}

function UploadMessage({ run }: { run: UploadRun }) {
  const location = useLocation()
  const { failure, notice } = run
  if (!failure && !notice) return null
  return (
    <div className="border-divider bg-muted max-nav:px-4 flex max-h-1/2 shrink-0 items-center justify-between gap-3 overflow-y-auto border-t px-5 py-2.5">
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

function UploadConnectAi() {
  const { t, locale } = useT()
  return (
    <Button
      asChild
      variant="ghost"
      className="text-link hover:text-link max-nav:h-11 shrink-0"
    >
      <Link to={withLang('/connect', locale)} target="_blank">
        <PlugsConnectedIcon aria-hidden="true" />
        {t('home.ai.connect')}
        <span className="sr-only">{t('upload.dialog.newTab')}</span>
      </Link>
    </Button>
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
}: {
  id: string
  failure: UploadFailure
  signInHref: string
}) {
  const { t } = useT()
  const { signIn, checkFiles } = failure
  return (
    <>
      {signIn ? (
        <Button
          asChild
          variant="outline"
          size="sm"
          className={uploadActionButtonClassName}
        >
          <Link
            to={signIn === 'session' ? signInHref : '/sign-in'}
            target="_blank"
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
  const everyone = baseVisibility === 'workspace'

  return (
    <section className={uploadProjectDefaultsClassName}>
      <p className={uploadProjectDefaultsCopyClassName}>
        {everyone ? (
          <>{t('projectShareDefaults.uploadDescriptionWorkspace')} </>
        ) : null}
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
