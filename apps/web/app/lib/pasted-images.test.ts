import { expect, test } from 'vitest'
import { validatePreparedStaticSitePath } from './static-site-bundle-paths'
import type { PastedImage } from './pasted-images'
import {
  imageDescriptionRange,
  imageMarkdown,
  imagesInMarkdown,
  namePastedImages,
  pastedImagesProblem,
} from './pasted-images'

const PNG = '\x89PNG\r\n\x1a\n'
const JPEG = '\xff\xd8\xff'
const image = (name: string, head = PNG, size = 16) => {
  const bytes = new Uint8Array(size)
  bytes.set(Array.from(head, (char) => char.charCodeAt(0)))
  return new File([bytes], name, { type: 'image/png' })
}

async function named(files: File[], existing: PastedImage[] = []) {
  const result = await namePastedImages(files, existing)
  if ('unsupported' in result) throw new Error(result.unsupported)
  return result.images
}

test('names each image by its file name and real type, without collisions', async () => {
  const first = await named([image('image.png')])
  const more = await named(
    [
      image('image.png'),
      image('Image.PNG'),
      image('写真 (1).png', JPEG),
      image('../../etc/a).png'),
      image('***.png'),
    ],
    first,
  )
  expect([...first, ...more].map(({ path }) => path)).toEqual([
    'images/image.png',
    'images/image-2.png',
    'images/Image-3.png',
    'images/写真-1.jpg',
    'images/etc-a.png',
    'images/image-4.png',
  ])
  expect(more[2]!.file.type).toBe('image/jpeg')
  for (const { path } of more)
    expect(validatePreparedStaticSitePath(`/${path}`, new Set())).toBeNull()
})

test('refuses a file that only claims to be an image', async () => {
  await expect(
    namePastedImages([image('a.png', '<svg/>')], []),
  ).resolves.toEqual({ unsupported: 'a.png' })
})

test('follows the text: only referenced images count, and their description can be found', async () => {
  const images = await named([image('a.png'), image('b.png')])
  const [a, b] = images
  expect(imageMarkdown(images, 'x\n', '\ny')).toBe(
    '![](images/a.png)\n\n![](images/b.png)',
  )
  expect(imageMarkdown([a!], 'before', ' after')).toBe(
    '\n\n![](images/a.png)\n\n',
  )
  expect(
    imagesInMarkdown('![](images/b.png) ![](images/a.png)', images),
  ).toEqual([b, a])
  const text = 'x ![Sales](images/b.png "Q3") y'
  expect(imagesInMarkdown(text, images)).toEqual([b])
  const range = imageDescriptionRange(text, b!.path)!
  expect(text.slice(range.start, range.end)).toBe('Sales')
  expect(imageDescriptionRange(text, a!.path)).toBeNull()
})

test.each([
  [51, 16, 'upload.error.tooManyImages'],
  [1, 10 * 1024 * 1024 + 1, 'upload.error.fileTooLarge'],
  [3, 9 * 1024 * 1024, 'upload.error.imagesTooLarge'],
  [50, 16, null],
])('checks %i images of %i bytes', (count, size, problem) => {
  const file = image('a.png', PNG, size)
  const images = Array.from({ length: count }, (_, n) => ({
    path: `images/${n}.png`,
    file,
  }))
  expect(pastedImagesProblem('text', images)).toBe(problem)
})
