export const SANDBOX_TEST_TOKEN = 'a'.repeat(64)

export function postFromFrame(
  frame: HTMLIFrameElement,
  data: Record<string, unknown>,
  origin = window.location.origin,
) {
  window.dispatchEvent(
    new MessageEvent('message', { origin, source: frame.contentWindow, data }),
  )
}

export function lastAcknowledgement(sent: {
  mock: { calls: readonly (readonly unknown[])[] }
}) {
  return sent.mock.calls.findLast(
    ([message]) => (message as { kind?: unknown }).kind === 'ready-check',
  )?.[0] as { challenge: string; [key: string]: unknown } | undefined
}

/**
 * Answer the parent the way the injected reporter does: announce `ready`,
 * then answer the parent's acknowledgement with the challenge it carries.
 * `sent` spies on the frame window's postMessage.
 */
export function completeSandboxHandshake(
  frame: HTMLIFrameElement,
  sent: { mock: { calls: readonly (readonly unknown[])[] } },
  origin = window.location.origin,
) {
  postFromFrame(frame, { source: 'artifactshare', kind: 'ready' }, origin)
  const acknowledgement = lastAcknowledgement(sent)
  if (!acknowledgement) throw new Error('The parent did not acknowledge ready')
  postFromFrame(
    frame,
    {
      source: 'artifactshare',
      kind: 'ready',
      challenge: acknowledgement.challenge,
      token: SANDBOX_TEST_TOKEN,
    },
    origin,
  )
  return acknowledgement
}
