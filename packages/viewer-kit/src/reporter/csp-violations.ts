import type { ReporterState } from './state.js'
import { VIOLATION_REPORTER_MARKER } from '../reporter-constants.js'
import { send } from './send.js'
import type { CspViolationBody } from '../reporter-protocol.js'

export function installCspViolations(ctx: ReporterState) {
  ctx.doc.addEventListener(VIOLATION_REPORTER_MARKER, function (event) {
    const message: CspViolationBody = {
      kind: 'csp-violation',
      directive: event.violatedDirective || event.effectiveDirective,
      blockedURI: event.blockedURI || 'inline',
      sourceFile: event.sourceFile || null,
      lineNumber: event.lineNumber || null,
    }
    if (typeof event.sample === 'string' && event.sample.length > 0) {
      // Indexing preserves the 80 UTF-16-unit bound without calling authored methods.
      let sample = ''
      for (let index = 0; index < event.sample.length && index < 80; index++)
        sample += event.sample[index]
      message.sample = sample
    }
    if (event.disposition === 'enforce' || event.disposition === 'report')
      message.disposition = event.disposition
    if (ctx.readyChallenge === '') {
      if (ctx.pendingCspViolationCount < 100) {
        ctx.pendingCspViolations[ctx.pendingCspViolationCount] = message
        ctx.pendingCspViolationCount += 1
      }
      return
    }
    send(ctx, message)
  })
}
