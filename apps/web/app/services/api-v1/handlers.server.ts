import type {
  ANY_OPERATION_ERRORS,
  ErrorCode,
  OperationId,
  operations,
} from '@artifactshare/contract/v1'
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import { isFlagOn } from '~/lib/feature-flags.server'
import type { DB } from '~/types/db'
import type { Caller } from './caller.server'

type Operations = typeof operations

type Refused<Code extends ErrorCode> = {
  refused: Code
  details?: Record<string, unknown>
}

export type Handlers = {
  [Id in OperationId]: (input: {
    db: Kysely<DB>
    caller: Caller
    params: z.output<Operations[Id]['params']>
  }) => Promise<
    | { ok: z.input<Operations[Id]['response']> }
    | Refused<
        Operations[Id]['errors'][number] | (typeof ANY_OPERATION_ERRORS)[number]
      >
  >
}

export const handlers: Handlers = {
  async getConnection({ caller: { appId, scopes, user } }) {
    return {
      ok: {
        app: { id: appId },
        person: { id: user.id, email: user.email, name: user.name },
        workspace: {
          id: user.workspaceId,
          name: user.workspaceName,
          domain: user.hd,
        },
        scopes: [...scopes],
        features: {
          meetings: await isFlagOn('meetings', {
            workspaceId: user.workspaceId,
          }),
        },
      },
    }
  },
}
