import { PlusIcon } from '@phosphor-icons/react'
import { useId, useState } from 'react'
import { useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { BotBadge } from '~/components/app/user-kind-badge'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import { Label } from '~/components/ui/label'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { changeSkillMaintainer, transferSkillOwner } from '~/lib/skill-default'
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
  | { kind: 'transfer' }

const ADD_BUTTON_ID = 'skill-maintainers-add'
const TRANSFER_BUTTON_ID = 'skill-maintainers-transfer'
const helpClassName = 'text-muted-foreground m-0 text-xs leading-5 text-pretty'

export function SkillMaintainersBody({
  skillId,
  mine,
  canUpdate,
  followsSource,
  people,
}: {
  skillId: string
  mine: boolean
  canUpdate: boolean
  followsSource: boolean
  people: SkillMaintainers
}) {
  const { t } = useT()
  const [dialog, setDialog] = useState<OpenDialog>({ kind: 'closed' })
  const close = () => setDialog({ kind: 'closed' })
  return (
    <>
      <dl className="m-0 flex flex-col gap-3">
        <DefaultRow label={t('skills.detail.maintainers.owner')}>
          <div className="flex min-h-7 min-w-0 items-center justify-between gap-2">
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
            {people.canManage ? (
              <Button
                id={TRANSFER_BUTTON_ID}
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground shrink-0"
                onClick={() => setDialog({ kind: 'transfer' })}
              >
                {t('skills.detail.maintainers.transfer')}
              </Button>
            ) : null}
          </div>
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
      <p className={helpClassName}>{t('skills.detail.maintainers.help')}</p>
      {canUpdate ? null : (
        <p className={helpClassName}>{t('skills.detail.maintainers.ask')}</p>
      )}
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
      {dialog.kind === 'transfer' ? (
        <TransferOwnerDialog
          skillId={skillId}
          owner={people.owner}
          mine={mine}
          followsSource={followsSource}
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

function useSkillPeopleChange(onClose: () => void) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [saving, setSaving] = useState(false)
  const [errorKey, setErrorKey] = useState<TKey | null>(null)
  async function run(
    save: () => ReturnType<typeof changeSkillMaintainer>,
    done:
      | 'skills.detail.maintainers.added'
      | 'skills.detail.maintainers.removed'
      | 'skills.detail.maintainers.transferred',
    fallbackName: string,
  ) {
    setSaving(true)
    setErrorKey(null)
    try {
      const result = await save()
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
  const { saving, errorKey, setErrorKey, run } = useSkillPeopleChange(onClose)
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
        void run(
          () => changeSkillMaintainer(skillId, { add: picked }),
          'skills.detail.maintainers.added',
          '',
        )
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
            skill={{ id: skillId, role: 'maintainer' }}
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
  const { saving, errorKey, run } = useSkillPeopleChange(onClose)
  return (
    <ConfirmActionDialog
      open
      destructive
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        void run(
          () => changeSkillMaintainer(skillId, { remove: person.id }),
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

function TransferOwnerDialog({
  skillId,
  owner,
  mine,
  followsSource,
  onClose,
}: {
  skillId: string
  owner: SkillPerson
  mine: boolean
  followsSource: boolean
  onClose: () => void
}) {
  const { t } = useT()
  const keepId = useId()
  const [picked, setPicked] = useState('')
  const [keep, setKeep] = useState(true)
  const { saving, errorKey, setErrorKey, run } = useSkillPeopleChange(onClose)
  return (
    <ConfirmActionDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        if (picked === '') {
          setErrorKey('skills.detail.maintainers.transferDialog.pickFirst')
          return
        }
        void run(
          () =>
            transferSkillOwner(skillId, { to: picked, keep_previous: keep }),
          'skills.detail.maintainers.transferred',
          '',
        )
      }}
      awaitResult
      returnFocusId={TRANSFER_BUTTON_ID}
      title={t('skills.detail.maintainers.transfer')}
      description={t('skills.detail.maintainers.transferDialog.body')}
      action={t('skills.detail.maintainers.transferDialog.action')}
      pending={saving}
      pendingLabel={t('skills.detail.maintainers.transferDialog.pending')}
      result={
        <>
          <RecipientPicker
            labelKey="skills.detail.maintainers.transferDialog.pick"
            excludeUserId=""
            skill={{ id: skillId, role: 'owner' }}
            currentUser={null}
            value={picked}
            onChange={(userId) => {
              setPicked(userId)
              setErrorKey(null)
            }}
            disabled={saving}
            allowNone={false}
          />
          <div className="flex items-center gap-[var(--spacing-2)]">
            <Checkbox
              id={keepId}
              checked={keep}
              onCheckedChange={(checked) => setKeep(checked === true)}
              disabled={saving}
            />
            <Label htmlFor={keepId} className="font-normal">
              {t('skills.detail.maintainers.transferDialog.keep', {
                name: displayName(owner),
              })}
            </Label>
          </div>
          {followsSource || mine ? (
            <ul className="text-muted-foreground m-0 flex list-disc flex-col gap-[var(--spacing-1)] pl-[var(--spacing-5)] text-sm">
              {followsSource ? (
                <li>
                  {t('skills.detail.maintainers.transferDialog.following')}
                </li>
              ) : null}
              {mine ? (
                <li>{t('skills.detail.maintainers.transferDialog.mine')}</li>
              ) : null}
            </ul>
          ) : null}
          <ChangeError errorKey={errorKey} />
        </>
      }
    />
  )
}
