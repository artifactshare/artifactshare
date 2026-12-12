import type { SubmissionResult } from '@conform-to/react/future'
import { useState, type FormEvent } from 'react'
import type { TKey } from '~/i18n/messages'

type Invalid = { result: SubmissionResult<TKey[]> }
type Outcome = { ok: boolean; code: string }

function isInvalid<Data extends Invalid | Outcome>(
  data: Data,
): data is Extract<Data, Invalid> {
  return 'result' in data
}

function isOutcome<Data extends Invalid | Outcome>(
  data: Data,
): data is Extract<Data, Outcome> {
  return 'ok' in data
}

export function useSettingsFormResult<Data extends Invalid | Outcome>(
  data: Data | undefined,
  pending: boolean,
) {
  const [editedAfter, setEditedAfter] = useState<Data>()
  return {
    lastResult: data && isInvalid(data) ? data.result : null,
    outcome:
      !pending && data && isOutcome(data) && data !== editedAfter
        ? data
        : undefined,
    formProps: <
      Props extends { onSubmit: (event: FormEvent<HTMLFormElement>) => void },
    >(
      props: Props,
    ) => ({
      ...props,
      'aria-busy': pending || undefined,
      onSubmit: (event: FormEvent<HTMLFormElement>) => {
        if (pending) event.preventDefault()
        else props.onSubmit(event)
      },
      onChange: () => setEditedAfter(data),
    }),
  }
}
