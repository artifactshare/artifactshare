import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { WORKSPACE_NAME_MAX_LENGTH } from '~/lib/team-management'

const required = { error: 'team.workspace.name.required' satisfies TKey }

export const workspaceNameFormSchema = z.object({
  workspaceName: z
    .string(required)
    .trim()
    .min(1, required)
    .max(WORKSPACE_NAME_MAX_LENGTH, {
      error: 'team.workspace.name.tooLong' satisfies TKey,
    }),
})
