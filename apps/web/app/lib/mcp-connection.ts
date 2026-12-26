import { z } from 'zod'

export const mcpAccessSchema = z.enum(['write', 'read'])
export type McpAccess = z.infer<typeof mcpAccessSchema>

export interface McpConnection {
  clientId: string
  name: string
  access: McpAccess
  connectedAt: string | null
  lastUsedAt: string | null
}
