import type { ReporterState } from './state.js'
import { send } from './send.js'

export function installMediaPermissionRequests(ctx: ReporterState) {
  const policy = (
    ctx.doc as Document & {
      featurePolicy?: { allowsFeature(feature: string): boolean }
    }
  ).featurePolicy
  if (
    policy &&
    policy.allowsFeature('microphone') &&
    policy.allowsFeature('display-capture')
  )
    return
  const devices = ctx.win.navigator?.mediaDevices as
    | (MediaDevices & Record<string, unknown>)
    | undefined
  if (devices) {
    for (const method of ['getUserMedia', 'getDisplayMedia']) {
      const original = devices[method]
      if (typeof original !== 'function') continue
      devices[method] = function (this: MediaDevices, ...args: unknown[]) {
        const result: Promise<MediaStream> = original.apply(this, args)
        result.catch((error: unknown) => {
          if ((error as { name?: unknown })?.name === 'NotAllowedError')
            requestMediaPermissions(ctx)
        })
        return result
      }
    }
  }
  const reporterScript = ctx.doc.currentScript
  ctx.doc.addEventListener('DOMContentLoaded', () => {
    const scripts = ctx.doc.scripts
    for (let index = 0; index < scripts.length; index++) {
      if (
        scripts[index] !== reporterScript &&
        /\b(?:getUserMedia|getDisplayMedia)\b/.test(
          scripts[index]?.textContent ?? '',
        )
      ) {
        requestMediaPermissions(ctx)
        return
      }
    }
  })
}

function requestMediaPermissions(ctx: ReporterState) {
  if (ctx.readyChallenge === '') ctx.pendingMediaPermissionRequest = true
  else send(ctx, { kind: 'media-permission-request' })
}
