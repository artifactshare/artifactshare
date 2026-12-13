import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { createRequestKeySchema } from './create-request-key'

export const PROJECT_NAME_MAX = 120
export const PROJECT_DESCRIPTION_MAX = 500

const nameRequired = { error: 'project.errorNameRequired' satisfies TKey }

export const projectFormSchema = z.object({
  name: z
    .string(nameRequired)
    .trim()
    .min(1, nameRequired)
    .transform((name) => name.slice(0, PROJECT_NAME_MAX)),
  description: z
    .string()
    .trim()
    .optional()
    .transform((text) => text?.slice(0, PROJECT_DESCRIPTION_MAX) || null),
  base_visibility: z.enum(['workspace', 'private']).catch('workspace'),
  workspace_default_role: z
    .enum(['viewer', 'contributor'])
    .catch('contributor'),
  idempotencyKey: createRequestKeySchema,
})
