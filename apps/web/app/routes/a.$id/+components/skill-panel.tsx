import { PuzzlePieceIcon, XIcon } from '@phosphor-icons/react'
import { useState, type ReactNode, type RefObject } from 'react'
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
import type { TKey } from '~/i18n/messages'
import { saveDefaultSkill } from '~/lib/skill-default'
import type { SkillPageDetails } from '~/services/skill/skill-page.server'
import { restoreViewerPanelFocus } from './viewer-dom'

type ScriptKind = NonNullable<SkillPageDetails['files'][number]['script']>
const SCRIPT_PLACES = ['server', 'cli'] as const
type ScriptPlace = (typeof SCRIPT_PLACES)[number]

const SCRIPT_PLACE: Record<ScriptKind, ScriptPlace> = {
  pure: 'server',
  network: 'cli',
  local: 'cli',
}

const SCRIPT_PLACE_TEXT: Record<
  ScriptPlace,
  { label: TKey; help: TKey; variant: 'info' | 'muted' }
> = {
  server: {
    label: 'skill.panel.script.pure',
    help: 'skill.panel.script.pureHelp',
    variant: 'info',
  },
  cli: {
    label: 'skill.panel.script.cli',
    help: 'skill.panel.script.cliHelp',
    variant: 'muted',
  },
}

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
  const { t, tPlural } = useT()
  const places = SCRIPT_PLACES.filter((place) =>
    skill.files.some(
      (file) => file.script !== null && SCRIPT_PLACE[file.script] === place,
    ),
  )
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
        aside={tPlural('project.fileCount', skill.files.length)}
      >
        <ul className="border-divider m-0 flex list-none flex-col rounded-[var(--r-md)] border p-0">
          {skill.files.map((file) => (
            <li
              key={file.path}
              className="border-divider flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-2.5 py-1.5 last:border-b-0"
            >
              <span className="text-foreground min-w-0 font-mono text-xs wrap-break-word">
                {file.path.replace(/^\//u, '')}
              </span>
              {file.script ? (
                <ScriptBadge place={SCRIPT_PLACE[file.script]} />
              ) : null}
            </li>
          ))}
        </ul>
        {places.length > 0 ? (
          <Stack gap="1" asChild>
            <dl className="m-0">
              {places.map((place) => (
                <Inline key={place} gap="2" align="start">
                  <dt className="shrink-0">
                    <ScriptBadge place={place} />
                  </dt>
                  <dd className="text-muted-foreground m-0 min-w-0 flex-1 text-xs">
                    {t(SCRIPT_PLACE_TEXT[place].help)}
                  </dd>
                </Inline>
              ))}
            </dl>
          </Stack>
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

function ScriptBadge({ place }: { place: ScriptPlace }) {
  const { t } = useT()
  const text = SCRIPT_PLACE_TEXT[place]
  return <Badge variant={text.variant}>{t(text.label)}</Badge>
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
