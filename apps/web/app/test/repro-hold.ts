import { commands } from 'vitest/browser'
import type { ReproDelayPoint } from './flaky-repro'

/**
 * A hold at `point` for a step that runs in the test's own page, or undefined
 * when this run does not hold there, so an unheld run keeps its own timing.
 * Ask once before the scenario starts, then await the hold at the step.
 */
export async function reproHoldAt(point: ReproDelayPoint) {
  return (await commands.reproHoldDelay(point))
    ? () => commands.reproHold(point)
    : undefined
}
