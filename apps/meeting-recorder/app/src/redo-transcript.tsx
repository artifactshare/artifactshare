import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@artifactshare/ui/field'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { type ReactNode, useId, useState } from 'react'

import { type Spoken, redoTranscript } from './api'
import { Confirm } from './confirm'
import { t } from './i18n/text.ts'

const SPOKEN = ['auto', 'japanese', 'english'] as const satisfies Spoken[]

export function RedoTranscript({
  id,
  hint,
  onRedone,
  children,
}: {
  id: number
  hint?: string
  onRedone: () => Promise<void>
  children: ReactNode
}) {
  const [spoken, setSpoken] = useState<Spoken>('auto')
  const text = t().meeting
  return (
    <Confirm
      hint={hint}
      title={text.redoTitle}
      details={<p>{t().common.sentences([text.redoBody, text.redoKeeps])}</p>}
      fields={<SpokenField spoken={spoken} onChange={setSpoken} />}
      action={text.redoAction}
      failure={t().transcribing.startFailed}
      run={async () => {
        await redoTranscript(id, spoken)
        await onRedone()
      }}
    >
      {children}
    </Confirm>
  )
}

function SpokenField({
  spoken,
  onChange,
}: {
  spoken: Spoken
  onChange: (spoken: Spoken) => void
}) {
  const id = useId()
  const text = t().meeting.spoken
  return (
    <FieldSet>
      <FieldLegend id={id} variant="label">
        {text.label}
      </FieldLegend>
      <RadioGroup
        aria-labelledby={id}
        value={spoken}
        onValueChange={(value) => {
          const next = SPOKEN.find((name) => name === value)
          if (next) onChange(next)
        }}
      >
        {SPOKEN.map((name) => (
          <Field key={name} orientation="horizontal">
            <RadioGroupItem
              id={`${id}${name}`}
              value={name}
              aria-describedby={name === 'auto' ? `${id}hint` : undefined}
            />
            <FieldContent>
              <FieldLabel htmlFor={`${id}${name}`}>{text[name]}</FieldLabel>
              {name === 'auto' && (
                <FieldDescription id={`${id}hint`}>
                  {text.autoHint}
                </FieldDescription>
              )}
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
      {spoken !== 'japanese' && (
        <FieldDescription>{text.download}</FieldDescription>
      )}
    </FieldSet>
  )
}
