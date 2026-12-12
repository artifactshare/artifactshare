import { expect } from 'vitest'

export async function waitForBrowserLayout() {
  await document.fonts.ready
  // Yield to already scheduled ordinary, non-suspending React commits before
  // inspecting the next frame's layout. This does not flush future updates,
  // suspended data, or concurrent work that needs additional tasks.
  await new Promise<void>((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      channel.port2.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

// Allow one CSS pixel for fractional layout and glyph rounding.
export function fits(size: number, available: number) {
  return size <= available + 1
}

export function expectReadAndStackedInOrder(...elements: Element[]) {
  for (const [index, element] of elements.slice(1).entries()) {
    const previous = elements[index]!
    expect(
      previous.compareDocumentPosition(element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(previous.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      element.getBoundingClientRect().top,
    )
  }
}

export function expectCentredBeside(control: Element, button: Element) {
  const left = control.getBoundingClientRect()
  const right = button.getBoundingClientRect()
  expect(right.left).toBeGreaterThanOrEqual(left.right)
  const offset = Math.abs(left.top + left.bottom - right.top - right.bottom) / 2
  expect(fits(offset, 0), `centres ${offset}px apart`).toBe(true)
}
