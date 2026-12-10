import {
  GitCommitIcon,
  PuzzlePieceIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react'
import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { AppSidePanel } from '~/components/app/app-side-panel'
import { IconButton } from '~/components/app/icon-button'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { SheetClose, SheetHeader, SheetTitle } from '~/components/ui/sheet'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import { useHydrated } from '~/hooks/use-hydrated'
import type { TKey } from '~/i18n/messages'
import { saveDefaultSkill } from '~/lib/skill-default'
import {
  bringInWaitingCommit,
  type BringInResult,
} from '~/lib/skill-waiting-update'
import type {
  SkillPageDetails,
  SkillPageSource,
} from '~/services/skill/skill-page.server'
import { restoreViewerPanelFocus } from './viewer-dom'

const bodyTextClassName = 'text-muted-foreground text-sm text-pretty'
const linkClassName =
  'text-link text-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

export function SkillPanel({
  skillId,
  skill,
  open,
  onOpenChange,
  returnFocusRef,
  collapsedFallbackRef,
  topbarCollapsed,
}: {
  skillId: string
  skill: SkillPageDetails | null
  open: boolean
  onOpenChange: (open: boolean) => void
  returnFocusRef: RefObject<HTMLElement | null>
  collapsedFallbackRef: RefObject<HTMLElement | null>
  topbarCollapsed: boolean
}) {
  const { t } = useT()
  if (skill === null) return null
  return (
    <AppSidePanel
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        restoreViewerPanelFocus({
          returnFocusRef,
          collapsedFallbackRef,
          topbarCollapsed,
        })
      }}
      topbar={topbarCollapsed ? 'none' : 'viewer'}
      aria-describedby={undefined}
    >
      <SheetHeader>
        <SheetTitle>
          <PuzzlePieceIcon size={16} aria-hidden="true" />
          <span>{t('skill.panel.title')}</span>
        </SheetTitle>
        <SheetClose asChild>
          <IconButton
            type="button"
            icon={XIcon}
            size="md"
            aria-label={t('common.close')}
          />
        </SheetClose>
      </SheetHeader>
      <SkillPanelBody skillId={skillId} skill={skill} />
    </AppSidePanel>
  )
}

export function SkillPanelBody({
  skillId,
  skill,
}: {
  skillId: string
  skill: SkillPageDetails
}) {
  const { t } = useT()
  const hasScripts = skill.files.some((file) => file.script)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3.5">
      <Stack gap="1">
        <Inline gap="2" align="center" className="min-w-0">
          <span className="text-foreground min-w-0 truncate text-base font-semibold">
            {skill.name}
          </span>
          <Badge variant="muted">v{skill.version}</Badge>
        </Inline>
        <p className={bodyTextClassName}>{skill.description}</p>
      </Stack>

      {skill.source ? (
        <SourceSection skillId={skillId} source={skill.source} />
      ) : null}

      <PanelSection
        id="skill-panel-projects"
        title={t('skill.panel.defaultFor')}
      >
        {skill.defaultFor.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {skill.defaultFor.map((project) => (
              <li key={project.id} className="min-w-0 truncate">
                <Link to={`/projects/${project.id}`} className={linkClassName}>
                  {project.name}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className={bodyTextClassName}>{t('skill.panel.defaultForNone')}</p>
        )}
      </PanelSection>

      <PanelSection id="skill-panel-mine" title={t('skill.panel.mine')}>
        <p className={bodyTextClassName}>{t('skill.panel.mineHelp')}</p>
        <MyDefaultControl skillId={skillId} myDefault={skill.myDefault} />
      </PanelSection>

      <PanelSection
        id="skill-panel-files"
        title={t('skill.panel.files')}
        aside={String(skill.files.length)}
      >
        <ul className="border-divider m-0 flex list-none flex-col rounded-[var(--r-md)] border p-0">
          {skill.files.map((file) => (
            <li
              key={file.path}
              className="border-divider flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-2.5 py-1 last:border-b-0"
            >
              <span className="text-foreground min-w-0 font-mono text-xs wrap-break-word">
                {file.path.replace(/^\//u, '')}
              </span>
              {file.script ? (
                <Badge variant="muted">{t('skill.panel.script')}</Badge>
              ) : null}
            </li>
          ))}
        </ul>
        {hasScripts ? (
          <p className="text-muted-foreground text-xs leading-5 text-pretty">
            {t('skill.panel.scriptHelp')}
          </p>
        ) : null}
      </PanelSection>
    </div>
  )
}

function PanelSection({
  id,
  title,
  aside,
  children,
}: {
  id: string
  title: string
  aside?: string
  children: ReactNode
}) {
  return (
    <Stack gap="2" asChild>
      <section aria-labelledby={id}>
        <Inline gap="2" align="center">
          <h3 id={id} className="text-foreground text-sm font-semibold">
            {title}
          </h3>
          {aside ? (
            <span className="text-muted-foreground text-xs">{aside}</span>
          ) : null}
        </Inline>
        {children}
      </section>
    </Stack>
  )
}

function SourceSection({
  skillId,
  source,
}: {
  skillId: string
  source: SkillPageSource
}) {
  const { t, locale } = useT()
  const formatRelative = useRelativeTime()
  const hydrated = useHydrated()
  const commitLinkRef = useRef<HTMLAnchorElement>(null)
  const checkedAt = hydrated
    ? formatRelative(source.checkedAt, locale)
    : `${source.checkedAt.slice(0, 16).replace('T', ' ')} UTC`
  return (
    <PanelSection id="skill-panel-source" title={t('skill.panel.source')}>
      <Stack gap="1">
        <a
          href={source.folderUrl}
          target="_blank"
          rel="noreferrer"
          className={`${linkClassName} font-mono text-xs wrap-break-word`}
        >
          {source.label}
        </a>
        <p className="text-muted-foreground m-0 text-xs">
          <a
            ref={commitLinkRef}
            href={source.commitUrl}
            target="_blank"
            rel="noreferrer"
            className="focus-visible:outline-ring underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {t('skill.panel.sourceCommit', {
              commit: source.commit.slice(0, 7),
            })}
          </a>
          {' · '}
          <time dateTime={source.checkedAt}>
            {t('skill.panel.sourceChecked', { when: checkedAt })}
          </time>
        </p>
      </Stack>
      {source.rolledBack ? (
        <Notice
          tone="warning"
          title={t('skill.panel.rolledBack')}
          link={{
            href: source.rolledBack.commitUrl,
            label: t('skill.panel.viewCommit'),
          }}
        >
          <p className={noticeDetailClassName}>
            {t('skill.panel.rolledBackHelp', {
              commit: source.rolledBack.commit.slice(0, 7),
            })}
          </p>
        </Notice>
      ) : null}
      {source.waiting ? (
        <WaitingUpdate
          skillId={skillId}
          waiting={source.waiting}
          onBroughtIn={() => commitLinkRef.current?.focus()}
        />
      ) : null}
      {source.problem ? (
        <Stack gap="1">
          <Inline gap="1" align="start">
            <WarningIcon
              size={16}
              aria-hidden="true"
              className="text-warning mt-0.5 shrink-0"
            />
            <p className="text-warning m-0 text-sm font-medium">
              {t('skill.panel.sourceProblem')}
            </p>
          </Inline>
          <p
            lang="en"
            className="text-muted-foreground m-0 text-xs leading-5 text-pretty"
          >
            {source.problem}
          </p>
        </Stack>
      ) : null}
      <p className={bodyTextClassName}>{t('skill.panel.sourceHelp')}</p>
    </PanelSection>
  )
}

const noticeDetailClassName =
  'text-muted-foreground m-0 text-xs leading-5 text-pretty'

function Notice({
  tone,
  title,
  link,
  children,
}: {
  tone: 'warning' | 'info'
  title: string
  link: { href: string; label: string }
  children: ReactNode
}) {
  const Icon = tone === 'warning' ? WarningIcon : GitCommitIcon
  return (
    <Stack gap="1">
      <Inline gap="1" align="start">
        <Icon
          size={16}
          aria-hidden="true"
          className={`${tone === 'warning' ? 'text-warning' : 'text-muted-foreground'} mt-0.5 shrink-0`}
        />
        <p
          className={`${tone === 'warning' ? 'text-warning' : 'text-foreground'} m-0 text-sm font-medium text-pretty`}
        >
          {title}{' '}
          <a
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className={`${linkClassName} font-normal`}
          >
            {link.label}
          </a>
        </p>
      </Inline>
      <Stack gap="1" className="pl-5">
        {children}
      </Stack>
    </Stack>
  )
}

const BRING_IN_MESSAGES = {
  'no-longer-waiting': 'skill.panel.bringInGone',
  'source-problem': 'skill.panel.bringInProblem',
  failed: 'skill.panel.bringInFailed',
} as const satisfies Record<Exclude<BringInResult['kind'], 'ok'>, TKey>

function WaitingUpdate({
  skillId,
  waiting,
  onBroughtIn,
}: {
  skillId: string
  waiting: NonNullable<SkillPageSource['waiting']>
  onBroughtIn: () => void
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Exclude<
    BringInResult,
    { kind: 'ok' }
  > | null>(null)

  async function bringIn() {
    setSaving(true)
    setOutcome(null)
    try {
      const result = await bringInWaitingCommit({
        skillId,
        commit: waiting.commit,
      })
      if (result.kind === 'failed' || result.kind === 'source-problem') {
        setOutcome(result)
        return
      }
      await revalidator.revalidate()
      if (result.kind === 'no-longer-waiting') {
        toast.info(t(BRING_IN_MESSAGES[result.kind]))
      } else {
        toast.success(t('skill.panel.broughtIn'))
      }
      onBroughtIn()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Notice
      tone="info"
      title={t('skill.panel.waiting', { commit: waiting.commit.slice(0, 7) })}
      link={{ href: waiting.changesUrl, label: t('skill.panel.viewChanges') }}
    >
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {waiting.scripts.map((path) => (
          <li
            key={path}
            className="text-foreground font-mono text-xs wrap-break-word"
          >
            {path.replace(/^\//u, '')}
          </li>
        ))}
      </ul>
      {waiting.canBringIn ? (
        <>
          <p className={noticeDetailClassName}>
            {t('skill.panel.waitingHelp')}
          </p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => void bringIn()}
            >
              {t(saving ? 'skill.panel.bringingIn' : 'skill.panel.bringIn')}
            </Button>
          </div>
          {outcome ? (
            <div role="alert">
              <p className="text-destructive m-0 text-xs">
                {t(BRING_IN_MESSAGES[outcome.kind])}
              </p>
              {outcome.kind === 'source-problem' ? (
                <p lang="en" className={noticeDetailClassName}>
                  {outcome.problem}
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <p className={noticeDetailClassName}>
          {t('skill.panel.waitingForOwner')}
        </p>
      )}
    </Notice>
  )
}

function MyDefaultControl({
  skillId,
  myDefault,
}: {
  skillId: string
  myDefault: boolean
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [saving, setSaving] = useState(false)
  const [errorKey, setErrorKey] = useState<TKey | null>(null)

  async function toggle() {
    setSaving(true)
    setErrorKey(null)
    try {
      const result = await saveDefaultSkill({
        projectId: null,
        skillId: myDefault ? null : skillId,
      })
      if (!result.ok) {
        setErrorKey(result.errorKey)
        return
      }
      await revalidator.revalidate()
      toast.success(
        t(myDefault ? 'skill.panel.mineCleared' : 'skill.panel.mineSet'),
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Stack gap="1">
      <Inline gap="2" align="center" justify="between" wrap>
        {myDefault ? (
          <span className="text-foreground text-sm font-medium">
            {t('skill.panel.myDefault')}
          </span>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={() => void toggle()}
        >
          {t(myDefault ? 'skill.panel.clearMine' : 'skill.panel.useAsMine')}
        </Button>
      </Inline>
      {errorKey ? (
        <p role="alert" className="text-destructive text-xs">
          {t(errorKey)}
        </p>
      ) : null}
    </Stack>
  )
}
