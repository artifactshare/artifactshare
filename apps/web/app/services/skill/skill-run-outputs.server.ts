const KEY_PREFIX = 'skill-runs/'
const OUTPUT_TTL_MS = 24 * 60 * 60 * 1000
const OUTPUT_REF =
  /^out_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})_(\d{1,4})$/u

type OutputMetadata = { user_id: string; name: string; expires_at: string }

function outputKey(runId: string, index: number): string {
  return `${KEY_PREFIX}${runId}/${index}`
}

export async function putSkillRunOutput(
  bucket: R2Bucket,
  output: {
    runId: string
    index: number
    userId: string
    name: string
    bytes: Uint8Array
    now: number
  },
): Promise<string> {
  const metadata: OutputMetadata = {
    user_id: output.userId,
    name: output.name,
    expires_at: new Date(output.now + OUTPUT_TTL_MS).toISOString(),
  }
  await bucket.put(outputKey(output.runId, output.index), output.bytes, {
    customMetadata: metadata,
  })
  return `out_${output.runId}_${output.index}`
}

export type SkillRunOutputRead =
  | { kind: 'ok'; runId: string; name: string; bytes: ArrayBuffer }
  | { kind: 'not-found' }
  | { kind: 'expired' }

export async function readSkillRunOutput(
  bucket: R2Bucket,
  ref: string,
  userId: string,
  now: number,
): Promise<SkillRunOutputRead> {
  const match = OUTPUT_REF.exec(ref)
  if (!match) return { kind: 'not-found' }
  const object = await bucket.get(outputKey(match[1]!, Number(match[2])))
  const metadata = object?.customMetadata as Partial<OutputMetadata> | undefined
  if (!object || metadata?.user_id !== userId) return { kind: 'not-found' }
  if (!isLive(metadata, now)) return { kind: 'expired' }
  return {
    kind: 'ok',
    runId: match[1]!,
    name: metadata.name ?? '',
    bytes: await object.arrayBuffer(),
  }
}

export async function sweepExpiredSkillRunOutputs(
  bucket: R2Bucket,
  now: number,
): Promise<number> {
  let deleted = 0
  let cursor: string | undefined
  do {
    const page = await bucket.list({
      prefix: KEY_PREFIX,
      include: ['customMetadata'],
      ...(cursor ? { cursor } : {}),
    })
    const expired = page.objects
      .filter((object) => !isLive(object.customMetadata, now))
      .map((object) => object.key)
    if (expired.length > 0) await bucket.delete(expired)
    deleted += expired.length
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return deleted
}

function isLive(
  metadata: Partial<OutputMetadata> | undefined,
  now: number,
): boolean {
  return Date.parse(metadata?.expires_at ?? '') > now
}
