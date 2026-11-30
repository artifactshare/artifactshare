import { agentDestinationSql } from './project-placement.server'
import type { Kysely } from 'kysely'
import type { SessionUser } from '~/lib/user'
import type { DB } from '~/types/db'
import type { CliAuthority } from '~/lib/cli-authority-policy'

type AgentAuthority = Extract<CliAuthority, { kind: 'agent' }>

export async function isAgentPublishableDestination(
  db: Kysely<DB>,
  user: Pick<SessionUser, 'id' | 'workspaceId' | 'email'>,
  authority: AgentAuthority,
  containerId: string | null,
) {
  if (user.workspaceId !== authority.workspaceId) return false
  if (!containerId) return false
  const row = await db
    .selectFrom('artifact_containers as c')
    .select('c.id')
    .where('c.id', '=', containerId)
    .where(agentDestinationSql(user, authority, containerId))
    .executeTakeFirst()
  return Boolean(row)
}
