import type { TKey } from '~/lib/i18n'
import { sniffImageType } from '@artifactshare/viewer-kit/image-type'
import { STATIC_SITE_UPLOAD_LIMITS } from '~/lib/product-contracts'

export type PastedImage = { path: string; file: File }

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

export const ACCEPTED_IMAGE_TYPES = Object.keys(IMAGE_EXTENSIONS).join(',')

export function areImages(files: ReadonlyArray<File>): boolean {
  return (
    files.length > 0 && files.every((file) => file.type.startsWith('image/'))
  )
}

export async function namePastedImages(
  files: ReadonlyArray<File>,
  existing: ReadonlyArray<PastedImage>,
): Promise<{ images: PastedImage[] } | { unsupported: string }> {
  const types = await Promise.all(
    files.map(async (file) =>
      sniffImageType(new Uint8Array(await file.slice(0, 12).arrayBuffer())),
    ),
  )
  const taken = new Set(existing.map(({ path }) => path.toLowerCase()))
  const named: PastedImage[] = []
  for (const [index, file] of files.entries()) {
    const type = types[index]
    if (!type) return { unsupported: file.name }
    const stem = imageStem(file.name)
    let path = `images/${stem}.${IMAGE_EXTENSIONS[type]}`
    for (let n = 2; taken.has(path.toLowerCase()); n++)
      path = `images/${stem}-${n}.${IMAGE_EXTENSIONS[type]}`
    taken.add(path.toLowerCase())
    named.push({ path, file: new File([file], path, { type }) })
  }
  return { images: named }
}

export function imageMarkdown(
  images: ReadonlyArray<PastedImage>,
  before: string,
  after: string,
): string {
  const references = images.map(({ path }) => `![](${path})`).join('\n\n')
  const lead = /\S.*$/.test(before) ? '\n\n' : ''
  const tail = /^.*\S/.test(after) ? '\n\n' : ''
  return `${lead}${references}${tail}`
}

export function imagesInMarkdown(
  markdown: string,
  images: ReadonlyArray<PastedImage>,
): PastedImage[] {
  return images
    .map((image) => ({ image, at: destinationIndex(markdown, image.path) }))
    .filter(({ at }) => at !== -1)
    .sort((a, b) => a.at - b.at)
    .map(({ image }) => image)
}

export function imageDescriptionRange(
  markdown: string,
  path: string,
): { start: number; end: number } | null {
  const end = destinationIndex(markdown, path)
  const start = markdown.lastIndexOf('![', end)
  return end === -1 || start === -1 ? null : { start: start + 2, end }
}

export function pastedImagesProblem(
  markdown: string,
  images: ReadonlyArray<PastedImage>,
): TKey | null {
  if (images.length > STATIC_SITE_UPLOAD_LIMITS.files)
    return 'upload.error.tooManyImages'
  if (
    images.some(({ file }) => file.size > STATIC_SITE_UPLOAD_LIMITS.fileBytes)
  )
    return 'upload.error.fileTooLarge'
  const total = images.reduce(
    (sum, { file }) => sum + file.size,
    new Blob([markdown]).size,
  )
  return images.length > 0 && total > STATIC_SITE_UPLOAD_LIMITS.totalBytes
    ? 'upload.error.imagesTooLarge'
    : null
}

export function imageName(path: string): string {
  return path.replace(/^images\/|\.[^.]*$/g, '')
}

function destinationIndex(markdown: string, path: string): number {
  const plain = markdown.indexOf(`](${path})`)
  return plain === -1 ? markdown.indexOf(`](${path} `) : plain
}

function imageStem(name: string): string {
  const stem = name
    .normalize('NFC')
    .replace(/\.[^.]*$/, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
  const [capped = ''] = /^.{0,60}/su.exec(stem.replace(/^-/, '')) ?? []
  return capped.replace(/-$/, '') || 'image'
}
