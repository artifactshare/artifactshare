import { ArtifactSurface } from '~/components/app/page-transition'
import { useState, type ComponentProps } from 'react'
import { CheckIcon, FileIcon, PlugsConnectedIcon } from '@phosphor-icons/react'
import { useHydrated } from '~/hooks/use-hydrated'
import { useT } from '~/hooks/use-t'
import { classifyCspViolation } from '~/lib/csp-violation-classification'
import { DELIVERY_UNAVAILABLE_PATH } from '~/lib/hosts'
import { VIEWER_FRAME_BOOTSTRAP_SCRIPT } from '~/lib/viewer-hash'
import { externalNavigationDestination } from '~/lib/viewer-navigation'
import { DeniedPanel } from '~/components/app/denied-panel'
import { Button } from '@artifactshare/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import {
  useSandboxFrameController,
  type SandboxFrameController,
  type SandboxFrameProps,
} from '../+hooks/use-sandbox-frame-controller'
import { CspBanner } from './csp-banner'
import { MediaPermissionNotice } from './media-permission-notice'
import { reloadViewerPage } from './reload-viewer-page'

export const SANDBOX_FRAME_ALLOW =
  'fullscreen; clipboard-write; language-model; summarizer; translator; language-detector'
const SANDBOX_FRAME_MEDIA_ALLOW = `${SANDBOX_FRAME_ALLOW}; microphone; display-capture`

const SANDBOX_FRAME_BASE_CLASS_NAME = 'block h-full w-full border-0'

export function sandboxFrameSurfaceClassName(followsAppTheme: boolean) {
  return followsAppTheme
    ? `${SANDBOX_FRAME_BASE_CLASS_NAME} bg-background [color-scheme:light_dark] dark:[color-scheme:dark] [[data-theme=light]_&]:[color-scheme:light]`
    : `${SANDBOX_FRAME_BASE_CLASS_NAME} bg-white [color-scheme:light]`
}

export function SandboxFrame(props: SandboxFrameProps) {
  const { t } = useT()
  if (new URL(props.url).pathname === DELIVERY_UNAVAILABLE_PATH) {
    return (
      <ViewerBodySurface>
        <div
          data-sandbox-state="delivery-unavailable"
          className="bg-background relative block h-full w-full overflow-hidden"
        >
          <div className="absolute inset-0 overflow-y-auto">
            <DeniedPanel
              icon={<FileIcon aria-hidden="true" />}
              title={t('vw.deliveryUnavailable.title')}
              body={t('vw.deliveryUnavailable.body')}
              actions={
                <Button size="sm" onClick={reloadViewerPage}>
                  {t('vw.deliveryUnavailable.reload')}
                </Button>
              }
            />
            <span className="sr-only" role="status" aria-live="polite">
              {t('vw.deliveryUnavailable.title')}
            </span>
          </div>
        </div>
        {props.children}
      </ViewerBodySurface>
    )
  }
  return <ActiveSandboxFrame {...props} />
}

function ActiveSandboxFrame(props: SandboxFrameProps) {
  const { shareableId, name, sandboxPermissions, children } = props
  const controller = useSandboxFrameController(props)
  const hydrated = useHydrated()
  const [clientMounted] = useState(hydrated)
  const frameSrc =
    clientMounted || controller.frameSourceChanged
      ? controller.frameUrl
      : undefined
  const sandboxOrigin = new URL(controller.frameUrl).origin
  const visibleViolations = controller.violations.flatMap((violation) => {
    const classification = classifyCspViolation(
      violation.sourceFile,
      sandboxOrigin,
      props.renderType,
      violation.blockedURI,
    )
    return classification === 'artifact' || props.canViewEnvironmentDiagnostics
      ? [{ ...violation, classification }]
      : []
  })

  return (
    <ViewerBodySurface>
      <ArtifactSurface artifactId={shareableId}>
        <div
          data-sandbox-state={controller.loadState}
          className="bg-background relative block h-full w-full overflow-hidden"
        >
          {controller.loadState !== 'ready' &&
          controller.loadState !== 'loading' ? (
            <div className="absolute inset-0 z-10 overflow-y-auto">
              <SandboxState controller={controller} />
            </div>
          ) : null}
          <iframe
            key={controller.frameInstance}
            ref={controller.frameRef}
            title={name}
            data-src={controller.frameUrl.split('#')[0]}
            src={frameSrc}
            suppressHydrationWarning
            allow={
              controller.mediaPermissions === 'enabled'
                ? SANDBOX_FRAME_MEDIA_ALLOW
                : SANDBOX_FRAME_ALLOW
            }
            sandbox={sandboxPermissions}
            referrerPolicy="no-referrer"
            className={`${sandboxFrameSurfaceClassName(props.followsAppTheme)} ${controller.loadState !== 'ready' && controller.loadState !== 'loading' ? 'hidden' : ''}`}
            onLoad={controller.handleFrameLoad}
          />
          <script
            dangerouslySetInnerHTML={{
              __html: VIEWER_FRAME_BOOTSTRAP_SCRIPT,
            }}
          />
          <noscript>
            <iframe
              title={name}
              src={props.url.split('#')[0]}
              allow={SANDBOX_FRAME_ALLOW}
              sandbox={sandboxPermissions}
              referrerPolicy="no-referrer"
              className={`absolute inset-0 z-10 ${sandboxFrameSurfaceClassName(props.followsAppTheme)}`}
            />
          </noscript>
          {controller.loadState === 'loading' ? <FrameLoading /> : null}
        </div>
      </ArtifactSurface>
      {children}
      <div className="max-w-sandbox-toast-max bottom-sandbox-banner-bottom pointer-events-none fixed right-4 left-4 z-50 flex flex-col items-stretch gap-2 *:pointer-events-auto sm:left-auto">
        {controller.mediaPermissions === 'requested' &&
        controller.loadState === 'ready' ? (
          <MediaPermissionNotice
            onEnable={controller.enableMediaPermissions}
            onDismiss={controller.dismissMediaPermissions}
          />
        ) : null}
        {visibleViolations.length > 0 && (
          <CspBanner violations={visibleViolations} />
        )}
      </div>
      <ExternalLinkInterstitial
        action={controller.pendingExternalNavigation}
        onCancel={controller.cancelExternalNavigation}
        onContinue={controller.continueExternalNavigation}
      />
    </ViewerBodySurface>
  )
}

function ExternalLinkInterstitial({
  action,
  onCancel,
  onContinue,
}: {
  action: SandboxFrameController['pendingExternalNavigation']
  onCancel: () => void
  onContinue: () => void
}) {
  const { t } = useT()
  const destination = action ? externalNavigationDestination(action.url) : ''
  return (
    <Dialog open={action !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('vw.externalLink.title')}</DialogTitle>
          <DialogDescription className="break-all">
            {t('vw.externalLink.destination', { hostname: destination })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {t('vw.externalLink.cancel')}
          </Button>
          <Button onClick={onContinue}>{t('vw.externalLink.continue')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ViewerBodySurface(props: ComponentProps<'main'>) {
  return (
    <main
      data-gap-audit-allow-touch
      className="bg-surface-warm relative min-h-0 flex-auto overflow-hidden overscroll-none [:root:active-view-transition_&]:bg-transparent"
      {...props}
    />
  )
}

function SandboxState({ controller }: { controller: SandboxFrameController }) {
  const { t } = useT()
  if (controller.loadState === 'blocked') {
    return (
      <div className="absolute inset-0 overflow-y-auto">
        <DeniedPanel
          icon={<PlugsConnectedIcon aria-hidden="true" />}
          title={t('vw.sandboxBlocked.title')}
          body={
            <>
              <p>{t('vw.sandboxBlocked.body')}</p>
              <p className="text-foreground mt-2 flex items-center justify-center gap-1.5 font-medium">
                <CheckIcon aria-hidden="true" size={16} />
                {t('vw.sandboxBlocked.reassurance')}
              </p>
            </>
          }
          actions={
            <>
              <Button
                size="sm"
                ref={controller.primaryActionRef}
                onClick={controller.retry}
              >
                {t('vw.sandboxBlocked.reload')}
              </Button>
              <p>{t('vw.sandboxBlocked.next')}</p>
              <details>
                <summary>{t('vw.sandboxBlocked.company')}</summary>
                <p className="mt-2">{t('vw.sandboxBlocked.admin')}</p>
              </details>
            </>
          }
        />
        <span className="sr-only" role="status" aria-live="polite">
          {t('vw.sandboxBlocked.title')}
        </span>
      </div>
    )
  }
  if (controller.loadState === 'paused') {
    return (
      <div className="absolute inset-0 overflow-y-auto">
        <DeniedPanel
          icon={<FileIcon aria-hidden="true" />}
          title={t('vw.sandboxPaused.title')}
          body={
            <>
              <p>{t('vw.sandboxPaused.body')}</p>
              <p className="text-foreground mt-2 flex items-center justify-center gap-1.5 font-medium">
                <CheckIcon aria-hidden="true" size={16} />
                {t('vw.sandboxPaused.reassurance')}
              </p>
            </>
          }
          actions={
            <>
              <Button
                size="sm"
                ref={controller.primaryActionRef}
                onClick={controller.retry}
                aria-describedby="sandbox-paused-guidance"
              >
                {t('vw.sandboxPaused.resume')}
              </Button>
              <p id="sandbox-paused-guidance">
                {t(
                  controller.retryFailed
                    ? 'vw.sandboxPaused.retryFailed'
                    : 'vw.sandboxPaused.next',
                )}
              </p>
            </>
          }
        />
        <span className="sr-only" role="status" aria-live="polite">
          {t('vw.sandboxPaused.title')}
        </span>
      </div>
    )
  }
  if (controller.loadState === 'resuming')
    return (
      <output
        aria-live="polite"
        className="text-muted-foreground absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm"
      >
        <div
          className="border-divider border-t-link size-6 animate-spin rounded-full border-2"
          aria-hidden="true"
        />
        {t('vw.sandboxResuming')}
      </output>
    )
  return null
}

function FrameLoading() {
  const { t } = useT()
  return (
    <output className="text-muted-foreground bg-surface-warm absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm">
      <div
        className="border-divider border-t-link size-6 animate-spin rounded-full border-2 [animation-duration:var(--anim-spin-duration)]"
        aria-hidden="true"
      />
      <span>{t('vw.frameLoading')}</span>
    </output>
  )
}
