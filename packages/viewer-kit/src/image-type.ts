const SIGNATURES = [
  { type: 'image/png', offset: 0, bytes: '\x89PNG\r\n\x1a\n' },
  { type: 'image/jpeg', offset: 0, bytes: '\xff\xd8\xff' },
  { type: 'image/gif', offset: 0, bytes: 'GIF87a' },
  { type: 'image/gif', offset: 0, bytes: 'GIF89a' },
  { type: 'image/webp', offset: 8, bytes: 'WEBP' },
] as const

export function sniffImageType(bytes: Uint8Array): string | null {
  const head = String.fromCharCode(...bytes.subarray(0, 12))
  const match = SIGNATURES.find((signature) =>
    head.startsWith(signature.bytes, signature.offset),
  )
  if (match?.type === 'image/webp' && !head.startsWith('RIFF')) return null
  return match?.type ?? null
}
