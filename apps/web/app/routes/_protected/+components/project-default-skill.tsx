import { useState } from 'react'
import { useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Label } from '~/components/ui/label'
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { saveDefaultSkill } from '~/lib/skill-default'
import { cn } from '~/lib/utils'
import type { ProjectSkillChoice } from '~/services/skill/skill-defaults.server'

export type ProjectDefaultSkill = {
  current: { id: string; name: string } | null
  choices: ProjectSkillChoice[] | null
}

const NO_SKILL = 'none'

const optionClassName =
  'border-divider cursor-pointer rounded-[var(--r-md)] border p-[var(--spacing-2)] font-normal has-disabled:cursor-not-allowed'

export function ProjectDefaultSkillDialog({
  open,
  onOpenChange,
  projectId,
  current,
  choices,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  current: ProjectDefaultSkill['current']
  choices: ProjectSkillChoice[]
}) {
  if (!open) return null
  return (
    <ProjectDefaultSkillDialogContent
      onOpenChange={onOpenChange}
      projectId={projectId}
      current={current}
      choices={choices}
    />
  )
}

function ProjectDefaultSkillDialogContent({
  onOpenChange,
  projectId,
  current,
  choices,
}: {
  onOpenChange: (open: boolean) => void
  projectId: string
  current: ProjectDefaultSkill['current']
  choices: ProjectSkillChoice[]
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
        ? t('project.defaultSkill.saved', { name: skill.name })
        : t('project.defaultSkill.cleared'),
    )
  }

  return (
    <Dialog open onOpenChange={(value) => !saving && onOpenChange(value)}>
      <DialogContent className="sm:max-w-md">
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
                title={choice.name}
                detail={choice.description}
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
              {t('project.defaultSkill.unavailableHelp')}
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
            disabled={saving || selected === saved || selectedUnavailable}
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
  unavailable = null,
}: {
  value: string
  title: string
  detail: string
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
          <span
            className={cn(
              'text-sm font-semibold',
              unavailable === null
                ? 'text-foreground'
                : 'text-muted-foreground',
            )}
          >
            {title}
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
