export type HomeAiEntry =
  | { kind: 'holdout' }
  | { kind: 'connect' }
  | { kind: 'waiting' }
  | { kind: 'arrived'; file: { id: string; title: string } }
  | { kind: 'done' }

const HOLDOUT_PERCENT = 20

export function homeAiEntryBucket(userId: string): number {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(`home-ai-entry-v1:${userId}`)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  }
  return hash % 100
}

export function inHomeAiEntryHoldout(userId: string): boolean {
  return homeAiEntryBucket(userId) < HOLDOUT_PERCENT
}
