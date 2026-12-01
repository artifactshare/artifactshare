import type { ReporterMessageBody } from '../reporter-protocol.js'
import type { ReporterState } from './state.js'

// Secret-bearing messages reach only captured messaging primordials.
export function send(ctx: ReporterState, message: ReporterMessageBody) {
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

export function trusted(ctx: ReporterState, event: Event) {
  try {
    return ctx.primordials.trustedGetter && ctx.primordials.trustedGetter.get
      ? ctx.primordials.trustedGet!(event) === true
      : event.isTrusted === true
  } catch (e) {
    return false
  }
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
  message: ReporterMessageBody,
): Record<string, unknown> {
  const payload: Record<string, unknown> = primitives.objectCreate(null)
  payload.source = 'artifactshare'
  // Do not invoke the authored realm's replaceable Array iterator with keys
  // of messages containing the private document token or ready challenge.
  const keys = primitives.objectKeys(message)
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]
    if (key === undefined) continue
    const value = (message as Record<string, unknown>)[key]
    if ((key === 'locus' || key === 'targetPath') && value === undefined)
      continue
    payload[key] = value
  }
  return payload
}
