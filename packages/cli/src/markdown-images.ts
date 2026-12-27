import type { Blob } from 'node:buffer'
import { stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { sniffImageType } from '@artifactshare/viewer-kit/image-type'
import { markdownImagePaths } from '@artifactshare/viewer-kit/markdown-renderer'
import {
  prepareUploadSelection,
  uploadReadError,
  type UploadBoundaryDependencies,
} from './upload-boundary.js'
import type { MissingImage, MissingImageReason } from './types.js'

const MAX_IMAGES = 50
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_TOTAL_BYTES = 25 * 1024 * 1024

type LocalImage = { path: string; blob: Blob; type: string }

export type LocalImages = { files: LocalImage[]; skipped: MissingImage[] }

export function isMarkdownFileName(name: string): boolean {
  return /\.(?:md|markdown)$/i.test(name)
}

export async function readMarkdownImages(
  documentPath: string,
  documentName: string,
  document: Blob,
  dependencies: UploadBoundaryDependencies = {},
): Promise<LocalImages> {
  const files: LocalImage[] = []
  const skipped: MissingImage[] = []
  let totalBytes = document.size
  for (const path of localImagePaths(await document.text(), documentName)) {
    if (files.length === MAX_IMAGES) {
      skipped.push({ path, reason: 'too_many' })
      continue
    }
    const image = await readLocalImage(documentPath, path, dependencies)
    if (typeof image === 'string') {
      skipped.push({ path, reason: image })
    } else if (totalBytes + image.blob.size > MAX_TOTAL_BYTES) {
      skipped.push({ path, reason: 'too_large' })
    } else {
      totalBytes += image.blob.size
      files.push(image)
    }
  }
  return { files, skipped }
}

export function localImagePaths(source: string, documentName: string) {
  return markdownImagePaths(source, `/${documentName}`).map((path) =>
    path.slice(1),
  )
}

export async function readLocalImage(
  documentPath: string,
  path: string,
  dependencies: UploadBoundaryDependencies = {},
): Promise<LocalImage | MissingImageReason> {
  if (path.split(/[\\/]/u).some((part) => part === '' || part.startsWith('.')))
    return 'not_allowed'
  const directory = resolve(
    dependencies.cwd ?? process.cwd(),
    dirname(documentPath),
  )
  const known = await stat(resolve(directory, path)).catch(() => null)
  if (known && known.size > MAX_IMAGE_BYTES) return 'too_large'
  try {
    const selection = await prepareUploadSelection(path, true, {
      ...dependencies,
      cwd: directory,
    })
    const { blob } = selection.files[0]!
    const type = sniffImageType(
      new Uint8Array(await blob.slice(0, 12).arrayBuffer()),
    )
    return type
      ? { path, type, blob: blob.slice(0, blob.size, type) }
      : 'unsupported_type'
  } catch (error) {
    const reason = uploadReadError(error, path).details?.reason
    if (reason === 'not_found') return 'not_found'
    return reason === 'link' || reason === 'parent_traversal'
      ? 'not_allowed'
      : 'unreadable'
  }
}

export function uploadedImages(
  missing: ReadonlyArray<string> | undefined,
  local?: LocalImages,
): { images?: { sent: string[]; missing: MissingImage[] } } {
  const sent = (local?.files ?? []).map((file) => file.path)
  if (sent.length === 0 && !missing?.length) return {}
  const reasons = new Map(
    (local?.skipped ?? []).map(({ path, reason }) => [
      path.normalize('NFC'),
      reason,
    ]),
  )
  return {
    images: {
      sent,
      missing: (missing ?? []).map((path) => ({
        path,
        reason: reasons.get(path) ?? 'not_sent',
      })),
    },
  }
}
