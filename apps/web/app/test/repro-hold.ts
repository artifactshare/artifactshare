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

/**
 * Runs `scenario` with the test page's MessageChannel messages delivered late
 * when this run holds at `point`. React's scheduler posts one per task, so a
 * held run sees a commit in the DOM before the effects that follow it run.
 */
export async function withReproHeldPortMessages<T>(
  point: ReproDelayPoint,
  scenario: () => Promise<T>,
) {
  if (!(await commands.reproHoldDelay(point))) return scenario()
  const post = MessagePort.prototype.postMessage
  MessagePort.prototype.postMessage = function (
    this: MessagePort,
    ...message: Parameters<MessagePort['postMessage']>
  ) {
    void commands.reproHold(point).then(() => post.apply(this, message))
  } as MessagePort['postMessage']
  try {
    return await scenario()
  } finally {
    MessagePort.prototype.postMessage = post
  }
}
