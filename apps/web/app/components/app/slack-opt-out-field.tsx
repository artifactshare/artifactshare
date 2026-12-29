import { useId } from 'react'
import { CheckboxCard } from '~/components/app/checkbox-card'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'

export function SlackOptOutField({
  channel,
  notice,
  checked,
  locked,
  onCheckedChange,
}: {
  channel: string | null
  notice: Extract<
    TKey,
    'upload.slackNotify.description' | 'slackNotify.share' | 'slackNotify.move'
  >
  checked: boolean
  locked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const { t } = useT()
  const id = useId()
  const outcome =
    channel === null
      ? ''
      : t(checked ? 'slackNotify.muted' : notice, { channel })
  return (
    <>
      <p role="status" className="sr-only">
        {outcome}
      </p>
      {channel === null ? null : (
        <CheckboxCard
          id={`${id}-slack`}
          label={t('upload.slackNotify.optOut')}
          description={outcome}
          checked={checked}
          locked={locked}
          onCheckedChange={onCheckedChange}
        />
      )}
    </>
  )
}
