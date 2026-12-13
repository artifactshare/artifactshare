import { PlusIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { BotBadge } from '~/components/app/user-kind-badge'
import { Button } from '~/components/ui/button'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { changeSkillMaintainer } from '~/lib/skill-default'
import { displayName } from '~/lib/team-management'
import type {
  SkillMaintainer,
  SkillMaintainers,
  SkillPerson,
} from '~/services/skill/skill-maintainers.server'
import { ConfirmActionDialog } from '../settings/+components/confirm-action-dialog'
import { RecipientPicker } from '../settings/+components/recipient-picker'
import { DefaultRow } from './skill-settings'

type OpenDialog =
  | { kind: 'closed' }
  | { kind: 'add' }
  | { kind: 'remove'; person: SkillMaintainer }

const ADD_BUTTON_ID = 'skill-maintainers-add'
const helpClassName = 'text-muted-foreground m-0 text-xs leading-5 text-pretty'

export function SkillMaintainersBody({
  skillId,
  mine,
  canUpdate,
  people,
}: {
  skillId: string
  mine: boolean
  canUpdate: boolean
  people: SkillMaintainers
}) {
  const { t } = useT()
  const [dialog, setDialog] = useState<OpenDialog>({ kind: 'closed' })
  const close = () => setDialog({ kind: 'closed' })
  return (
    <>
      <dl className="m-0 flex flex-col gap-3">
        <DefaultRow label={t('skills.detail.maintainers.owner')}>
          <PersonName
            person={people.owner}
            label={
              mine
                ? t('skills.detail.maintainers.you', {
                    name: displayName(people.owner),
                  })
                : displayName(people.owner)
            }
          />
        </DefaultRow>
        <DefaultRow label={t('skills.detail.maintainers.list')}>
          {people.maintainers.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {people.maintainers.map((person) => (
                <li
                  key={person.id}
                  className="flex min-h-7 min-w-0 items-center justify-between gap-2"
                >
                  <PersonName person={person} label={displayName(person)} />
                  {people.canManage ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground shrink-0"
                      aria-label={t('skills.detail.maintainers.removeLabel', {
                        name: displayName(person),
                      })}
                      onClick={() => setDialog({ kind: 'remove', person })}
                    >
                      {t('skills.detail.maintainers.remove')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground m-0 text-sm">
              {t('skills.detail.maintainers.none')}
            </p>
          )}
          {people.canManage ? (
            <div>
              <Button
                id={ADD_BUTTON_ID}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDialog({ kind: 'add' })}
              >
                <PlusIcon aria-hidden="true" />
                {t('skills.detail.maintainers.add')}
              </Button>
            </div>
          ) : null}
        </DefaultRow>
      </dl>
      <p className={helpClassName}>
        {t('skills.detail.maintainers.help')}
        {canUpdate ? null : ` ${t('skills.detail.maintainers.ask')}`}
      </p>
      {dialog.kind === 'add' ? (
        <AddMaintainerDialog skillId={skillId} onClose={close} />
      ) : null}
      {dialog.kind === 'remove' ? (
        <RemoveMaintainerDialog
          skillId={skillId}
          person={dialog.person}
          onClose={close}
        />
      ) : null}
    </>
  )
}

function PersonName({ person, label }: { person: SkillPerson; label: string }) {
  return (
    <span className="text-foreground inline-flex min-w-0 flex-wrap items-center gap-1.5 text-sm [overflow-wrap:anywhere]">
      {label}
      {person.kind === 'bot' ? <BotBadge /> : null}
    </span>
  )
}

function useMaintainerChange(skillId: string, onClose: () => void) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [saving, setSaving] = useState(false)
  const [errorKey, setErrorKey] = useState<TKey | null>(null)
  async function run(
    change: { add: string } | { remove: string },
    done:
      | 'skills.detail.maintainers.added'
      | 'skills.detail.maintainers.removed',
    fallbackName: string,
  ) {
    setSaving(true)
    setErrorKey(null)
    try {
      const result = await changeSkillMaintainer(skillId, change)
      if (!result.ok) {
        setErrorKey(result.errorKey)
        return
      }
      await revalidator.revalidate()
      toast.success(
        t(done, {
          name: result.person ? displayName(result.person) : fallbackName,
        }),
      )
      onClose()
    } finally {
      setSaving(false)
    }
  }
  return { saving, errorKey, setErrorKey, run }
}

function ChangeError({ errorKey }: { errorKey: TKey | null }) {
  const { t } = useT()
  return errorKey ? (
    <p role="alert" className="text-destructive m-0 text-sm">
      {t(errorKey)}
    </p>
  ) : null
}

function AddMaintainerDialog({
  skillId,
  onClose,
}: {
  skillId: string
  onClose: () => void
}) {
  const { t } = useT()
  const [picked, setPicked] = useState('')
  const { saving, errorKey, setErrorKey, run } = useMaintainerChange(
    skillId,
    onClose,
  )
  return (
    <ConfirmActionDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        if (picked === '') {
          setErrorKey('skills.detail.maintainers.addDialog.pickFirst')
          return
        }
        void run({ add: picked }, 'skills.detail.maintainers.added', '')
      }}
      awaitResult
      returnFocusId={ADD_BUTTON_ID}
      title={t('skills.detail.maintainers.add')}
      description={t('skills.detail.maintainers.addDialog.body')}
      action={t('skills.detail.maintainers.addDialog.action')}
      pending={saving}
      pendingLabel={t('skills.detail.maintainers.addDialog.pending')}
      result={
        <>
          <RecipientPicker
            labelKey="skills.detail.maintainers.addDialog.pick"
            excludeUserId=""
            skillId={skillId}
            currentUser={null}
            value={picked}
            onChange={(userId) => {
              setPicked(userId)
              setErrorKey(null)
            }}
            disabled={saving}
            allowNone={false}
          />
          <ChangeError errorKey={errorKey} />
        </>
      }
    />
  )
}

function RemoveMaintainerDialog({
  skillId,
  person,
  onClose,
}: {
  skillId: string
  person: SkillMaintainer
  onClose: () => void
}) {
  const { t } = useT()
  const name = displayName(person)
  const { saving, errorKey, run } = useMaintainerChange(skillId, onClose)
  return (
    <ConfirmActionDialog
      open
      destructive
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        void run(
          { remove: person.id },
          'skills.detail.maintainers.removed',
          name,
        )
      }}
      awaitResult
      returnFocusId={ADD_BUTTON_ID}
      title={t('skills.detail.maintainers.removeDialog.title', { name })}
      description={t('skills.detail.maintainers.removeDialog.body')}
      action={t('skills.detail.maintainers.remove')}
      pending={saving}
      pendingLabel={t('skills.detail.maintainers.removeDialog.pending')}
      result={<ChangeError errorKey={errorKey} />}
    />
  )
}
