import { defineBrowserCommand } from '@vitest/browser-playwright'
import {
  recordReproHold,
  reproDelay,
  type ReproDelayPoint,
} from './flaky-repro'

export const reproHoldDelay = defineBrowserCommand(
  (_context, point: ReproDelayPoint) => reproDelay(point),
)

export const reproHold = defineBrowserCommand(
  async (_context, point: ReproDelayPoint) => {
    recordReproHold(point)
    // test-wait: elapsed-time — a hold is an elapsed-time delay by design. It
    // widens one window that a passing run closes too fast to observe.
    await new Promise((done) => setTimeout(done, reproDelay(point)))
  },
)

declare module 'vitest/browser' {
  interface BrowserCommands {
    reproHoldDelay: (point: ReproDelayPoint) => Promise<number>
    reproHold: (point: ReproDelayPoint) => Promise<void>
  }
}
