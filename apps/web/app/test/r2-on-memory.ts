import { createHash } from 'node:crypto'

// An R2Bucket-shaped binding over a Map, so worker and service tests run the
// real storage module instead of a fake `getArtifact`. It covers what the
// product calls: put() with httpMetadata, customMetadata, storageClass, an md5 to
// verify and an If-None-Match: * condition, head(), get() with and without a
// Range header, prefix list(), and delete(). A ranged get returns the
// requested slice as the body and keeps `size` at the whole object's length, as
// R2 does, so the product derives Content-Range from the object.
type StoredObject = {
  bytes: Uint8Array
  contentType: string | undefined
  customMetadata: Record<string, string> | undefined
  storageClass: string
  uploaded: Date
}

function md5(bytes: Uint8Array): Buffer {
  return createHash('md5').update(bytes).digest()
}

const UPLOADED_AT = new Date('2026-05-22T00:00:00.000Z')

function unsupported(): never {
  throw new Error('Unsupported R2 bucket operation')
}

function requestedRange(
  range: R2Range | Headers | undefined,
  size: number,
): { offset: number; length: number } | null {
  if (!range) return null
  if (!(range instanceof Headers)) {
    if ('suffix' in range && range.suffix !== undefined) {
      const length = Math.min(range.suffix, size)
      return { offset: size - length, length }
    }
    const offset = 'offset' in range ? (range.offset ?? 0) : 0
    const length = 'length' in range ? (range.length ?? size) : size
    return { offset, length: Math.min(length, size - offset) }
  }
  const match = range.get('Range')?.match(/^bytes=(\d*)-(\d*)$/)
  if (!match) return null
  const [, start, end] = match
  if (start === undefined || end === undefined) return null
  if (start === '') {
    const length = Math.min(Number(end), size)
    return { offset: size - length, length }
  }
  const offset = Number(start)
  const last = end === '' ? size - 1 : Math.min(Number(end), size - 1)
  return { offset, length: last - offset + 1 }
}

function storedResponse(
  key: string,
  stored: StoredObject,
  range: { offset: number; length: number } | null,
) {
  const slice = range
    ? stored.bytes.subarray(range.offset, range.offset + range.length)
    : stored.bytes
  const copy = () => Uint8Array.from(slice)
  return {
    key,
    size: stored.bytes.byteLength,
    uploaded: stored.uploaded,
    httpMetadata: stored.contentType
      ? { contentType: stored.contentType }
      : undefined,
    customMetadata: stored.customMetadata,
    storageClass: stored.storageClass,
    checksums: { md5: Uint8Array.from(md5(stored.bytes)).buffer },
    range: range ?? undefined,
    get body(): ReadableStream<Uint8Array> {
      return new Response(copy() as BodyInit).body!
    },
    bytes: () => Promise.resolve(copy()),
    arrayBuffer: () => new Response(copy() as BodyInit).arrayBuffer(),
    text: () => Promise.resolve(new TextDecoder().decode(slice)),
  }
}

export function r2OnMemory(): R2Bucket {
  const objects = new Map<string, StoredObject>()
  return {
    put: async (key: string, body: BodyInit | null, options?: R2PutOptions) => {
      const bytes = new Uint8Array(await new Response(body ?? '').arrayBuffer())
      const expected = options?.md5 as ArrayBuffer | undefined
      if (expected && !md5(bytes).equals(Buffer.from(expected)))
        throw new Error('put: The MD5 checksum you specified did not match')
      const onlyIfAbsent =
        options?.onlyIf instanceof Headers &&
        options.onlyIf.get('If-None-Match') === '*'
      if (onlyIfAbsent && objects.has(key)) return null
      const stored: StoredObject = {
        bytes,
        contentType: options?.httpMetadata
          ? (options.httpMetadata as R2HTTPMetadata).contentType
          : undefined,
        customMetadata: options?.customMetadata
          ? { ...options.customMetadata }
          : undefined,
        storageClass: options?.storageClass ?? 'Standard',
        uploaded: UPLOADED_AT,
      }
      objects.set(key, stored)
      return storedResponse(key, stored, null)
    },
    get: (key: string, options?: { range?: R2Range | Headers }) => {
      const stored = objects.get(key)
      if (!stored) return Promise.resolve(null)
      return Promise.resolve(
        storedResponse(
          key,
          stored,
          requestedRange(options?.range, stored.bytes.byteLength),
        ),
      )
    },
    delete: (keys: string | string[]) => {
      for (const key of [keys].flat()) objects.delete(key)
      return Promise.resolve()
    },
    head: (key: string) => {
      const stored = objects.get(key)
      return Promise.resolve(stored ? storedResponse(key, stored, null) : null)
    },
    list: (options?: R2ListOptions) =>
      Promise.resolve({
        objects: [...objects]
          .filter(([key]) => key.startsWith(options?.prefix ?? ''))
          .toSorted(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, stored]) => storedResponse(key, stored, null)),
        truncated: false,
        delimitedPrefixes: [],
      }),
    createMultipartUpload: unsupported,
    resumeMultipartUpload: unsupported,
  } as unknown as R2Bucket
}
