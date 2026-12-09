import {
  SkillFileParamsSchema,
  SkillGetQuerySchema,
} from '@artifactshare/contract'
import { errorResponse } from '~/lib/api-errors'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import { readSkillFile } from '~/services/skill/skill-read.server'
import {
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import type { Route } from './+types/api.cli.skills.$id.files.$'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const parsed = SkillFileParamsSchema.safeParse(params)
  const query = SkillGetQuerySchema.safeParse({
    version: url.searchParams.get('version') ?? undefined,
  })
  if (!parsed.success) return skillReadErrorResponse({ kind: 'not-found' })
  if (!query.success)
    return errorResponse(
      'invalid-query',
      'version must be a positive version number.',
      400,
    )

  const result = await withDb((db) =>
    readSkillFile(
      db,
      {
        user,
        surface: 'cli',
        agent: cliAgentAuthority(getCliAuthority(context)),
      },
      parsed.data.id,
      parsed.data['*'],
      query.data.version ?? null,
    ),
  )
  if (result.kind !== 'ok') return skillReadErrorResponse(result)
  return new Response(result.bytes, {
    headers: {
      'content-type': result.file.mimeType,
      'content-length': String(result.file.size),
      'content-disposition': 'attachment',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
      'content-security-policy':
        "default-src 'none'; frame-ancestors 'none'; form-action 'none'",
    },
  })
}
