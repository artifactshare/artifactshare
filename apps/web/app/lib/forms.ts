import { configureForms, shape, type FormValue } from '@conform-to/react/future'
import {
  coerceFormValue,
  formatResult,
  getConstraints,
  isSchema,
} from '@conform-to/zod/v4/future'
import type { z, ZodType } from 'zod'
import type { ZodMiniType } from 'zod/mini'
import type { TKey } from '~/i18n/messages'

export function validateForm<Schema extends z.core.$ZodType>(
  schema: Schema,
  payload: Record<string, FormValue>,
) {
  return formatResult(coerceFormValue(schema).safeParse(payload), {
    formatIssues: (issues) => issues.map((issue) => issue.message as TKey),
  })
}

type Forms = ReturnType<
  typeof configureForms<TKey[], ZodType | ZodMiniType, TKey[]>
>

const forms = configureForms({
  shouldValidate: 'onBlur',
  shouldRevalidate: 'onInput',
  isSchema,
  isError: shape<TKey[]>(),
  getConstraints,
  validateSchema: (schema, payload) => {
    const { error, value } = validateForm(schema, payload)
    return { error, value: value as never }
  },
})

export const useForm: Forms['useForm'] = forms.useForm
export const useIntent: Forms['useIntent'] = forms.useIntent
