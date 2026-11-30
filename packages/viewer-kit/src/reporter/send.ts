import type { ReporterState } from './state.js'

// Secret-bearing messages reach only captured messaging primordials.
export function send(ctx: ReporterState, message: Record<string, unknown>) {
  try {
    let payload = createMessagePayload(ctx.primordials, message)
    if (ctx.previewCapability) {
      payload.previewCapability = ctx.previewCapability
      payload.documentGeneration = ctx.previewGeneration
      payload.sequence = ++ctx.previewSendSequence
    }
    ctx.primordials.savedPostMessage(ctx.primordials.savedParent, payload, '*')
  } catch (e) {}
}

export function readEventValue<T>(
  ctx: ReporterState,
  getter: ((event: Event) => T) | null,
  event: Event,
) {
  if (!getter) return null
  try {
    return getter(event)
  } catch (e) {
    return null
  }
}

export function createMessagePayload(
  primitives: Pick<ReporterState['primordials'], 'objectCreate' | 'objectKeys'>,
  message: Record<string, unknown>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = primitives.objectCreate(null)
  payload.source = 'artifactshare'
  // Do not invoke the authored realm's replaceable Array iterator with keys
  // of messages containing the private document token or ready challenge.
  const keys = primitives.objectKeys(message)
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]
    if ((key === 'locus' || key === 'targetPath') && message[key] === undefined)
      continue
    payload[key] = message[key]
  }
  return payload
}
