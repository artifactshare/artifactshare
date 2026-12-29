import { Alert, AlertDescription } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'
import { useRef, useState } from 'react'
import { useFetcher } from 'react-router'
import { DeviceAccount } from '~/components/app/device-account'
import { FocusedFlowBrand } from '~/components/app/focused-flow-brand'
import { LandingHero, LandingShell } from '~/components/app/landing-shell'
import {
  landingSubClassName,
  landingTitleClassName,
} from '~/components/app/landing-styles'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import {
  ProjectCandidatePicker,
  type ProjectCandidateOption,
} from '~/components/app/project-candidate-picker'
import { PublicFooter } from '~/components/app/public-footer'
import { ProjectScopeChip } from '~/components/app/visibility-chip'
import { useT } from '~/hooks/use-t'
import type { PublisherDestination } from '~/modules/organize'

type Change = { intent: 'allow' | 'remove'; name: string; projectId: string }
type Answer = { intent: 'allow' | 'remove'; ok: boolean }

export function AppDestinations({
  account,
  appName,
  destinations,
}: {
  account: { email: string; workspace: string | null }
  appName: string
  destinations: PublisherDestination[]
}) {
  const { t } = useT()
  const fetcher = useFetcher<Answer>()
  const [change, setChange] = useState<Change | null>(null)
  const listHeading = useRef<HTMLHeadingElement>(null)
  const isBusy = fetcher.state !== 'idle'
  const send = (next: Change) => {
    setChange(next)
    listHeading.current?.focus()
    void fetcher.submit(
      { intent: next.intent, projectId: next.projectId },
      { method: 'post' },
    )
  }
  return (
    <LandingShell>
      <LandingHero className="pb-6">
        <FocusedFlowBrand />
        <h1 className={landingTitleClassName}>{t('destinations.title')}</h1>
        <p className={landingSubClassName}>
          {t('destinations.sub', { app: appName })}
        </p>
        <DeviceAccount
          account={account}
          disabled={isBusy}
          label="device.otherAccount.label"
        />
        <div className="flex w-full max-w-80 flex-col gap-6 text-left">
          <section aria-labelledby="destinations-allowed">
            <h2
              id="destinations-allowed"
              ref={listHeading}
              tabIndex={-1}
              className={`m-0 text-sm font-semibold ${focusReturnTargetClassName}`}
            >
              {t('destinations.allowed')}
            </h2>
            <ChangeResult
              change={change}
              answer={isBusy ? null : (fetcher.data ?? null)}
            />
            <AllowedProjects
              destinations={destinations}
              removing={
                isBusy && change?.intent === 'remove' ? change.projectId : null
              }
              disabled={isBusy}
              onRemove={({ projectId, name }) =>
                send({ intent: 'remove', projectId, name })
              }
            />
          </section>
          <AllowProject
            key={destinations.map(({ projectId }) => projectId).join()}
            allowed={destinations}
            isAllowing={isBusy && change?.intent === 'allow'}
            disabled={isBusy}
            onAllow={({ id, name }) =>
              send({ intent: 'allow', projectId: id, name })
            }
          />
        </div>
      </LandingHero>
      <PublicFooter variant="minimal" />
    </LandingShell>
  )
}

function ChangeResult({
  change,
  answer,
}: {
  change: Change | null
  answer: Answer | null
}) {
  const { t } = useT()
  return (
    <>
      <p role="status" className="text-success my-2 text-sm empty:my-0">
        {change && answer?.ok
          ? t(`destinations.done.${answer.intent}`, { project: change.name })
          : null}
      </p>
      {answer?.ok === false ? (
        <Alert variant="destructive" className="my-2">
          <AlertDescription>
            {t(`destinations.failed.${answer.intent}`)}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  )
}

function AllowedProjects({
  destinations,
  removing,
  disabled,
  onRemove,
}: {
  destinations: PublisherDestination[]
  removing: string | null
  disabled: boolean
  onRemove: (destination: PublisherDestination) => void
}) {
  const { t } = useT()
  if (destinations.length === 0)
    return (
      <p className="text-muted-foreground m-0 mt-1 text-sm">
        {t('destinations.none')}
      </p>
    )
  return (
    <>
      <ul className="divide-border border-border m-0 mt-2 list-none divide-y rounded-lg border p-0">
        {destinations.map((destination) => (
          <li
            key={destination.projectId}
            className="flex items-start justify-between gap-3 px-3 py-2"
          >
            <div className="flex min-w-0 flex-col items-start gap-1">
              <span className="text-sm font-medium wrap-anywhere">
                {destination.name}
              </span>
              <ProjectScopeChip baseVisibility={destination.baseVisibility} />
              {destination.canPost ? (
                <ShareNotes effects={destination} />
              ) : (
                <Note>{t('destinations.cannotPost')}</Note>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:min-h-11"
              disabled={disabled}
              pending={removing === destination.projectId}
              pendingLabel={t('destinations.removing')}
              aria-label={t('destinations.removeLabel', {
                project: destination.name,
              })}
              onClick={() => onRemove(destination)}
            >
              {t('destinations.remove')}
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground m-0 mt-2 text-sm">
        {t('destinations.removeNote')}
      </p>
    </>
  )
}

function ShareNotes({
  effects: { hasGuests, slackChannel },
}: {
  effects: { hasGuests: boolean; slackChannel: string | null }
}) {
  const { t } = useT()
  return (
    <>
      {hasGuests ? <Note>{t('destinations.guests')}</Note> : null}
      {slackChannel ? (
        <Note>{t('destinations.slack', { channel: slackChannel })}</Note>
      ) : null}
    </>
  )
}

function Note({ children }: { children: string }) {
  return (
    <span className="text-muted-foreground block text-xs wrap-anywhere">
      {children}
    </span>
  )
}

function bringIntoView(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'nearest' })
}

function AllowProject({
  allowed,
  isAllowing,
  disabled,
  onAllow,
}: {
  allowed: PublisherDestination[]
  isAllowing: boolean
  disabled: boolean
  onAllow: (project: ProjectCandidateOption) => void
}) {
  const { t } = useT()
  const [project, setProject] = useState<ProjectCandidateOption | null>(null)
  return (
    <section aria-labelledby="destination-project-label">
      <h2
        id="destination-project-label"
        className="m-0 mb-1 text-sm font-semibold"
      >
        {t('destinations.add')}
      </h2>
      <p
        id="destination-limits"
        className="text-muted-foreground m-0 mb-3 text-sm"
      >
        {t('destinations.limits')}
      </p>
      <ProjectCandidatePicker
        id="destination-project"
        ariaLabelledBy="destination-project-label"
        ariaDescribedBy="destination-limits"
        disabled={disabled}
        purpose="app-destination"
        excludedProjectIds={allowed.map(({ projectId }) => projectId)}
        value={project}
        onChange={setProject}
      />
      {project ? (
        <div key={project.id} ref={bringIntoView} className="mt-4 scroll-mb-6">
          <p className="m-0 text-sm font-medium wrap-anywhere">
            {t('destinations.chosen', { project: project.name })}
          </p>
          {project.effects ? <ShareNotes effects={project.effects} /> : null}
          <Button
            type="button"
            className="mt-2 w-full max-sm:min-h-11"
            disabled={disabled}
            pending={isAllowing}
            pendingLabel={t('destinations.allowing')}
            onClick={() => onAllow(project)}
          >
            {t('destinations.allow')}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
