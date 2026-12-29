import { CaretDownIcon, PuzzlePieceIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Link, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { OfficialSkillBadge } from '~/components/app/official-skill-badge'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { Alert, AlertDescription } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import { Label } from '@artifactshare/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@artifactshare/ui/popover'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@artifactshare/ui/sheet'
import { useMediaQuery } from '~/hooks/use-media-query'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { saveDefaultSkill } from '~/lib/skill-default'
import {
  shownSkillDescription,
  shownSkillTitle,
  starterOfId,
} from '~/lib/skill-starters'
import { cn } from '@artifactshare/ui/utils'
import type { SkillDefaultChain } from '~/services/skill/skill-default-chain.server'
import type { ProjectSkillChoice } from '~/services/skill/skill-defaults.server'

export type ProjectDefaultSkill = {
  chain: SkillDefaultChain
  choices: ProjectSkillChoice[] | null
  canChangeWorkspace: boolean
  canShareWithWorkspace: boolean
}

type CurrentSkill = { id: string; title: string } | null

const NO_SKILL = 'none'

const optionClassName =
  'border-divider cursor-pointer rounded-[var(--r-md)] border p-[var(--spacing-2)] font-normal has-disabled:cursor-not-allowed'

export function ProjectDefaultSkillDialog({
  open,
  onOpenChange,
  projectId,
  current,
  choices,
  canShareWithWorkspace,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  current: CurrentSkill
  choices: ProjectSkillChoice[]
  canShareWithWorkspace: boolean
}) {
  if (!open) return null
  return (
    <ProjectDefaultSkillDialogContent
      onOpenChange={onOpenChange}
      projectId={projectId}
      current={current}
      choices={choices}
      canShareWithWorkspace={canShareWithWorkspace}
    />
  )
}

function ProjectDefaultSkillDialogContent({
  onOpenChange,
  projectId,
  current,
  choices,
  canShareWithWorkspace,
}: {
  onOpenChange: (open: boolean) => void
  projectId: string
  current: CurrentSkill
  choices: ProjectSkillChoice[]
  canShareWithWorkspace: boolean
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const saved = current?.id ?? NO_SKILL
  const [selected, setSelected] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [errorKey, setErrorKey] = useState<TKey | null>(null)
  const someUnavailable = choices.some((choice) => !choice.membersCanOpen)
  const selectedUnavailable =
    choices.find((choice) => choice.id === selected)?.membersCanOpen === false

  async function save() {
    const skill =
      selected === NO_SKILL
        ? null
        : (choices.find((choice) => choice.id === selected) ?? null)
    setSaving(true)
    setErrorKey(null)
    const result = await saveDefaultSkill({
      projectId,
      skillId: skill?.id ?? null,
    })
    if (!result.ok) {
      setErrorKey(result.errorKey)
      setSaving(false)
      void revalidator.revalidate()
      return
    }
    await revalidator.revalidate()
    onOpenChange(false)
    toast.success(
      skill
        ? t('project.defaultSkill.saved', { name: shownSkillTitle(t, skill) })
        : t('project.defaultSkill.cleared'),
    )
  }

  return (
    <Dialog open onOpenChange={(value) => !saving && onOpenChange(value)}>
      <DialogContent closeLabel={t('common.close')} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('project.defaultSkill.label')}</DialogTitle>
          <DialogDescription>
            {t('project.defaultSkill.description')}
          </DialogDescription>
        </DialogHeader>
        <Stack gap="2">
          <RadioGroup
            value={selected}
            onValueChange={(value) => {
              setSelected(value)
              setErrorKey(null)
            }}
            disabled={saving}
            aria-label={t('project.defaultSkill.label')}
            className="max-h-80 gap-[var(--spacing-1)] overflow-y-auto"
          >
            <SkillOption
              value={NO_SKILL}
              title={t('project.defaultSkill.none')}
              detail={t('project.defaultSkill.noneDetail')}
            />
            {choices.map((choice) => (
              <SkillOption
                key={choice.id}
                value={choice.id}
                title={shownSkillTitle(t, choice)}
                detail={shownSkillDescription(t, choice)}
                official={Boolean(choice.official)}
                unavailable={
                  choice.membersCanOpen
                    ? null
                    : t('project.defaultSkill.unavailable')
                }
              />
            ))}
          </RadioGroup>
          {choices.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              {t('project.defaultSkill.empty')}
            </p>
          ) : null}
          {someUnavailable ? (
            <p className="text-muted-foreground text-xs">
              {t(
                canShareWithWorkspace
                  ? 'project.defaultSkill.unavailableHelp'
                  : 'project.defaultSkill.unavailableHelpPersonal',
              )}
            </p>
          ) : null}
        </Stack>
        {errorKey ? (
          <Alert variant="destructive">
            <AlertDescription>{t(errorKey)}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t('project.cancel')}
          </Button>
          <Button
            type="button"
            disabled={selected === saved || selectedUnavailable}
            pending={saving}
            pendingLabel={t(
              starterOfId(selected)
                ? 'settings.mySkill.officialAdding'
                : 'settings.saving',
            )}
            onClick={() => void save()}
          >
            {t('project.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SkillOption({
  value,
  title,
  detail,
  official = false,
  unavailable = null,
}: {
  value: string
  title: string
  detail: string
  official?: boolean
  unavailable?: string | null
}) {
  const id = `default-skill-${value}`
  return (
    <Label htmlFor={id} className={optionClassName}>
      <Inline gap="2" align="start" className="min-w-0">
        <RadioGroupItem
          value={value}
          id={id}
          disabled={unavailable !== null}
          className="mt-0.5"
        />
        <Stack gap="0.5" className="min-w-0">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className={cn(
                'min-w-0 text-sm font-semibold',
                unavailable === null
                  ? 'text-foreground'
                  : 'text-muted-foreground',
              )}
            >
              {title}
            </span>
            {official ? <OfficialSkillBadge /> : null}
          </span>
          <span className="text-muted-foreground line-clamp-2 text-xs">
            {detail}
          </span>
          {unavailable ? (
            <span className="text-muted-foreground text-xs font-semibold">
              {unavailable}
            </span>
          ) : null}
        </Stack>
      </Inline>
    </Label>
  )
}

const PHONE_QUERY = '(max-width: 519.98px)'

type ChainLevel = 'project' | 'user' | 'workspace'

const LEVELS: ChainLevel[] = ['project', 'user', 'workspace']

const LEVEL_TITLE: Record<ChainLevel, TKey> = {
  project: 'project.skillChain.project',
  user: 'project.skillChain.user',
  workspace: 'project.skillChain.workspace',
}

const APPLIES_AS: Record<ChainLevel, TKey> = {
  project: 'project.skillChain.appliesProject',
  user: 'project.skillChain.appliesUser',
  workspace: 'project.skillChain.appliesWorkspace',
}

export function ProjectSkillChain({
  skill,
  onChangeProject,
}: {
  skill: ProjectDefaultSkill
  onChangeProject: () => void
}) {
  const { t } = useT()
  const isPhone = useMediaQuery(PHONE_QUERY)
  const [open, setOpen] = useState(false)
  const { chain } = skill
  const applied = chain.effective ? chain[chain.effective] : null
  const summary =
    chain.effective && applied
      ? t(APPLIES_AS[chain.effective], {
          title: shownSkillTitle(t, applied),
        })
      : t('project.skillChain.noneApplies')
  const changeProject = () => {
    setOpen(false)
    onChangeProject()
  }
  const trigger = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-auto min-h-7 max-w-full gap-1.5 py-0.5 text-xs whitespace-normal"
      aria-label={t('project.skillChain.open', { summary })}
    >
      <PuzzlePieceIcon size={14} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 text-left [overflow-wrap:anywhere]">
        {summary}
      </span>
      <CaretDownIcon size={12} aria-hidden="true" className="shrink-0" />
    </Button>
  )
  const body = (
    <ChainSteps
      skill={skill}
      onChangeProject={skill.choices ? changeProject : null}
    />
  )
  if (isPhone)
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent
          side="bottom"
          className="gap-0 rounded-t-xl"
          aria-describedby={undefined}
        >
          <SheetHeader>
            <SheetTitle>{t('project.skillChain.title')}</SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost" size="sm">
                {t('project.skillChain.close')}
              </Button>
            </SheetClose>
          </SheetHeader>
          <div className="overflow-y-auto px-4 pb-6">{body}</div>
        </SheetContent>
      </Sheet>
    )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        aria-labelledby="project-skill-chain-title"
        className="w-96 max-w-(--radix-popover-content-available-width) p-4"
      >
        <h2
          id="project-skill-chain-title"
          className="text-foreground m-0 text-sm font-semibold"
        >
          {t('project.skillChain.title')}
        </h2>
        {body}
      </PopoverContent>
    </Popover>
  )
}

function ChainSteps({
  skill,
  onChangeProject,
}: {
  skill: ProjectDefaultSkill
  onChangeProject: (() => void) | null
}) {
  const { t } = useT()
  const { chain } = skill
  const usedIndex = chain.effective ? LEVELS.indexOf(chain.effective) : -1
  const action = (level: ChainLevel) => {
    if (level === 'project')
      return onChangeProject ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={t('project.defaultSkill.changeLabel')}
          onClick={onChangeProject}
        >
          {t('project.defaultSkill.change')}
        </Button>
      ) : (
        <span className="text-muted-foreground text-xs">
          {t('project.skillChain.adminsChange')}
        </span>
      )
    if (level === 'user')
      return (
        <Link
          to="/settings/skills"
          className={chainLinkClassName}
          aria-label={t('project.skillChain.changeMine')}
        >
          {t('project.defaultSkill.change')}
        </Link>
      )
    return skill.canChangeWorkspace ? (
      <Link
        to="/settings/workspace-skills"
        className={chainLinkClassName}
        aria-label={t('project.skillChain.changeWorkspace')}
      >
        {t('project.defaultSkill.change')}
      </Link>
    ) : (
      <span className="text-muted-foreground text-xs">
        {t('project.skillChain.adminsChange')}
      </span>
    )
  }
  return (
    <div className="mt-3">
      <Stack gap="3">
        <ol className="border-divider m-0 flex list-none flex-col border-t p-0">
          {LEVELS.map((level, index) => {
            const used = index === usedIndex
            const ref = chain[level]
            return (
              <li
                key={level}
                aria-current={used ? 'step' : undefined}
                className="border-divider flex items-start gap-3 border-b py-3"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold',
                    used
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-divider text-faint',
                  )}
                >
                  {index + 1}
                </span>
                <Stack gap="0.5" className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'text-xs',
                      used ? 'text-muted-foreground' : 'text-faint',
                    )}
                  >
                    {t(LEVEL_TITLE[level])}
                  </span>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      className={cn(
                        'min-w-0 text-sm [overflow-wrap:anywhere]',
                        used ? 'text-foreground font-semibold' : 'text-faint',
                      )}
                    >
                      {ref
                        ? shownSkillTitle(t, ref)
                        : t('project.skillChain.unset')}
                    </span>
                    {ref?.official ? <OfficialSkillBadge /> : null}
                  </div>
                </Stack>
                <div className="shrink-0">{action(level)}</div>
              </li>
            )
          })}
        </ol>
        <Link to="/skills" className={cn(chainLinkClassName, 'self-start')}>
          {t('project.skillChain.catalog')}
        </Link>
      </Stack>
    </div>
  )
}

const chainLinkClassName =
  'text-link text-xs font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
