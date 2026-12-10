import { z } from 'zod'

export type BringInResult =
  | { kind: 'ok' }
  | { kind: 'no-longer-waiting' }
  | { kind: 'source-problem'; problem: string }
  | { kind: 'failed' }

const ErrorBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
})

export async function bringInWaitingCommit(target: {
  skillId: string
  commit: string
}): Promise<BringInResult> {
  const response = await fetch(`/api/skills/${target.skillId}/waiting-update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commit: target.commit }),
  }).catch(() => null)
  if (!response) return { kind: 'failed' }
  if (response.ok) return { kind: 'ok' }
  const body = ErrorBodySchema.safeParse(
    await response.json().catch(() => null),
  )
  if (!body.success) return { kind: 'failed' }
  if (body.data.error.code === 'nothing-waiting')
    return { kind: 'no-longer-waiting' }
  if (body.data.error.code === 'skill-source-unavailable')
    return { kind: 'source-problem', problem: body.data.error.message }
  return { kind: 'failed' }
}
